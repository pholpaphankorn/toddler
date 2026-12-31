import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults, type Config } from "../../../src/domain/config/index.ts";
import {
  GitHubForge,
  NoneForge,
  type Forge,
  type Polled,
} from "../../../src/adapters/forge/index.ts";
import {
  AttentionError,
  JobStore,
  type Job,
} from "../../../src/domain/jobs/index.ts";
import { Landing } from "../../../src/orchestration/landing/index.ts";
import type { Agents } from "../../../src/orchestration/runner/agents/index.ts";
import type { Control } from "../../../src/orchestration/runner/control/index.ts";
import type { Outage } from "../../../src/orchestration/runner/outage/index.ts";
import { createProject } from "../../../src/orchestration/runner/project/index.ts";
import type { Workspace } from "../../../src/orchestration/runner/workspace/index.ts";
import type { Clock } from "../../../src/orchestration/scheduler/index.ts";
import {
  command,
  type Command,
} from "../../../src/infrastructure/utils/index.ts";
import { rebuild } from "../../../src/orchestration/landing/host-merge.ts";
import { verifyTail } from "../../../src/infrastructure/utils/index.ts";
import { HostError } from "../../../src/infrastructure/utils/index.ts";
import type { Verified } from "../../../src/orchestration/stage/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import {
  CloseRefused,
  type Tracker,
} from "../../../src/adapters/tracker/index.ts";
import {
  hostMerge,
  issueFile,
  landingRepo,
  withIssue,
  type LandingRepo,
} from "../../landing-repo.ts";
import { captureConsole } from "../../capture-console.ts";

// Landing prints its progress lines; each test silences them and puts the console back when it ends.
let silenced: { restore(): void };
beforeEach(() => {
  silenced = captureConsole();
});
afterEach(() => silenced.restore());

const config: Config = {
  ...defaults,
  landing: "request",
  repository: "example/repo",
  verify: "make check",
  install: "",
  format: "",
  forge: "none",
  issues: "files",
};
const issue = (number: number) => ({
  number,
  labels: [],
  title: `Issue ${number}`,
  body: "Fix the behavior",
});
const PR = "https://github.com/example/repo/pull/1";

// Landing on real git with a fake tracker and verify and an in-memory store; the forge is the real NoneForge
// unless a test brings its own.
function build(
  repo: LandingRepo,
  options: {
    config?: Partial<Config>;
    forge?: Forge;
    tracker?: Tracker;
    verify?: (sha: string) => Verified;
    job?: Partial<Job>;
    wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
    gitCommand?: Command;
    waitOpen?: Outage["waitOpen"];
    timingPath?: string;
  } = {},
) {
  const cfg = { ...config, ...options.config };
  const job: Job = {
    number: 1,
    branch: "toddler/local-1",
    baseBranch: "main",
    baseSha: "",
    status: "approved",
    reviewRounds: 0,
    mergeFixRounds: 0,
    implementer: "codex",
    reviewer: "claude",
    reviewedSha: repo.reviewed,
    report: {
      verdict: "approved",
      findings: [],
      summary: "Corrected the handling",
      validation: "Checks passed",
    },
    ...options.job,
  };
  const store = new JobStore(
    { repository: cfg.repository, jobs: { 1: job } },
    () => {},
  );
  const verified: string[] = [];
  const tracker: Tracker =
    options.tracker ??
    ({
      requestReference: (item: { number: number }) => ({
        ref: `local issue ${item.number}`,
        closes: "",
      }),
      close: async () => undefined,
    } as unknown as Tracker);
  const abort = new AbortController();
  const waits: number[] = [];
  // Virtual time: waits move it on, and so can a test.
  const time = { skew: 0 };
  const clock: Clock = {
    now: () => Date.now() + time.skew,
    wait: options.wait
      ? (ms, signal) => {
          waits.push(ms);
          return options.wait!(ms, signal);
        }
      : async (ms) => {
          waits.push(ms);
          time.skew += ms;
        },
  };
  // Host git: a failure is a host fault, except merge-base's "not an ancestor".
  const project = createProject({
    root: repo.root,
    config: cfg,
    clock,
    git: command,
    timingPath: options.timingPath,
  });
  const landing = new Landing({
    project: { ...project, gitCommand: options.gitCommand ?? command },
    // A forced stop here is the interrupt itself, so a delivery sees it at once.
    control: { forced: abort.signal } as Control,
    outage: {
      forge: options.forge ?? new NoneForge(repo.root),
      tracker,
      waitOpen: options.waitOpen ?? (async () => {}),
      offlineAfter: async () => false,
      failed: async () => assert.fail("no failed call is asked again here"),
      recovered: () => {},
      backingOff: () => false,
    } as unknown as Outage,
    workspace: {
      ready: async () => true,
      isDiskFailure: async () => false,
    } as unknown as Workspace,
    agents: {
      verify: async (_job: Job, sha: string) => {
        verified.push(sha);
        return options.verify?.(sha) ?? { passed: true };
      },
    } as unknown as Agents,
    store,
  });
  return {
    landing,
    store,
    job,
    verified,
    abort,
    waits,
    time,
    land: () => landing.land(issue(1), abort.signal),
  };
}

// A forge whose polls are scripted in order; deliver records the SHA and opens a waiting request.
function scripted(
  repo: LandingRepo,
  polls: Polled["state"][],
  hook?: (state: Polled["state"]) => void,
) {
  const delivered: string[] = [];
  const polledShas: string[] = [];
  const forge: Forge = {
    request: { name: "pull request" },
    hasRequest: async () => false,
    base: async (branch = "main") => {
      repo.git("fetch", "-q", "origin", branch);
      return { branch, ref: `origin/${branch}` };
    },
    poll: async ({ sha }) => {
      polledShas.push(sha);
      const state = polls.shift();
      if (!state) throw new Error("poll script ran out");
      hook?.(state);
      return { state } as Polled;
    },
    deliver: async (input) => {
      delivered.push(input.sha);
      return { state: "waiting", url: PR };
    },
    doctorChecks: () => [],
  };
  return { forge, delivered, polledShas };
}

const attention =
  (reason: AttentionError["reason"], detail?: RegExp) => (error: unknown) =>
    error instanceof AttentionError &&
    error.reason === reason &&
    (!detail || detail.test(error.message));

async function withRepo(run: (repo: LandingRepo) => Promise<void>) {
  const repo = landingRepo();
  try {
    await run(repo);
  } finally {
    rmSync(repo.top, { recursive: true, force: true });
  }
}

test("landing holds Parent Controls edits for phol but lands other config edits normally", async () => {
  for (const changesRules of [true, false]) {
    await withRepo(async (repo) => {
      mkdirSync(join(repo.root, ".sandcastle"));
      const sha = repo.commit(
        "toddler/local-1",
        ".sandcastle/config.json",
        JSON.stringify(
          changesRules
            ? { parentControl: { internet: "off" } }
            : { verify: "test" },
        ),
      );
      const s = scripted(repo, ["none", "landed"]);
      let hold: boolean | undefined;
      const deliver = s.forge.deliver;
      s.forge.deliver = async (input) => {
        hold = input.hold;
        return deliver(input);
      };
      const h = build(repo, {
        forge: s.forge,
        config: { landing: changesRules ? "push" : "request" },
        job: { reviewedSha: sha },
      });
      assert.equal(await h.land(), changesRules ? "approved" : "landed");
      assert.equal(!!hold, changesRules);
      if (changesRules) {
        assert.match(h.job.holdReason!, /rules.*waiting for phol to merge/i);
        s.forge.poll = async (input) => {
          assert.equal(input.pr, PR);
          return { state: "landed" };
        };
        await h.landing.recheck();
        assert.equal(h.job.status, "landed");
      }
    });
  }
});

test("an empty committed config followed by unrelated settings lands normally", async () => {
  await withRepo(async (repo) => {
    mkdirSync(join(repo.root, ".sandcastle"));
    writeFileSync(join(repo.root, ".sandcastle/config.json"), "");
    repo.git("add", ".sandcastle/config.json");
    repo.git("commit", "-qm", "empty config");
    repo.git("push", "-q", "origin", "main");
    repo.git("checkout", "-q", "toddler/local-1");
    repo.git("merge", "-q", "main");
    const sha = repo.commit(
      "toddler/local-1",
      ".sandcastle/config.json",
      '{"verify":"test"}',
    );
    const s = scripted(repo, ["none", "landed"]);
    const h = build(repo, { forge: s.forge, job: { reviewedSha: sha } });
    assert.equal(await h.land(), "landed");
    assert.equal(h.job.holdReason, undefined);
  });
});

test("interrupted delivery does not mark an older request as a completed hold", async () => {
  await withRepo(async (repo) => {
    mkdirSync(join(repo.root, ".sandcastle"));
    const sha = repo.commit(
      "toddler/local-1",
      ".sandcastle/config.json",
      '{"parentControl":{}}',
    );
    const s = scripted(repo, ["none"]);
    const abort = new AbortController();
    s.forge.deliver = async () => {
      abort.abort();
      throw new Error("interrupted");
    };
    const h = build(repo, {
      forge: s.forge,
      job: { reviewedSha: sha, pr: PR },
    });
    assert.equal(await h.landing.land(issue(1), abort.signal), undefined);
    assert.equal(h.job.holdReason, undefined);
  });
});

test("a local Parent Controls edit waits until phol merges the branch", async () => {
  await withRepo(async (repo) => {
    mkdirSync(join(repo.root, ".sandcastle"));
    const sha = repo.commit(
      "toddler/local-1",
      ".sandcastle/config.json",
      '{"parentControl":{}}',
    );
    repo.git("checkout", "-q", "main");
    const h = build(repo, { job: { reviewedSha: sha } });
    assert.equal(await h.land(), "approved");
    assert.notEqual(repo.git("rev-parse", "main"), sha);
    assert.match(h.job.holdReason!, /waiting for phol to merge/);
    repo.git("merge", "--ff-only", sha);
    await h.landing.recheck();
    assert.equal(h.job.status, "landed");
  });
});

test("a local held branch includes the files tracker close commit", async () => {
  await withRepo(async (repo) => {
    withIssue(repo, "open");
    const sha = repo.commit(
      "toddler/local-1",
      ".sandcastle/config.json",
      '{"parentControl":{}}',
    );
    repo.git("checkout", "-q", "main");
    const h = build(repo, {
      tracker: new FilesTracker(repo.root, command),
      job: { reviewedSha: sha },
    });
    assert.equal(await h.land(), "approved");
    repo.git("merge", "--ff-only", "toddler/local-1");
    assert.match(repo.git("show", `main:${issueFile}`), /status: closed/);
    await h.landing.recheck();
    assert.equal(h.job.status, "landed");
  });
});

test("NoneForge: a clean compare-and-swap lands and fast-forwards a clean checked-out base; poll follows the base", async () => {
  for (const checkedOut of [true, false]) {
    await withRepo(async (repo) => {
      if (!checkedOut) repo.git("checkout", "-qb", "another");
      const h = build(repo);
      const forge = new NoneForge(repo.root);
      const poll = () =>
        forge.poll({
          branch: "toddler/local-1",
          sha: repo.reviewed,
          base: "main",
        });
      assert.deepEqual(await poll(), { state: "none" });
      assert.equal(await h.land(), "landed");
      assert.equal(h.job.status, "landed");
      assert.deepEqual([...h.store.landedThisRun], [1]);
      assert.equal(repo.git("rev-parse", "main"), repo.reviewed);
      assert.deepEqual(h.verified, [], "nothing to merge, nothing to verify");
      assert.deepEqual(await poll(), { state: "landed" });
      if (checkedOut) {
        assert.equal(repo.git("rev-parse", "HEAD"), repo.reviewed);
        assert.equal(repo.git("status", "--porcelain"), "");
      } else assert.equal(repo.git("branch", "--show-current"), "another");
    });
  }
});

test("NoneForge: a base moved during verify is moved, then landing merges again and lands", async () => {
  await withRepo(async (repo) => {
    const first = repo.commit("main", "first");
    let second = "";
    const h = build(repo, {
      verify: () => {
        // The race: other work lands between the host merge and deliver.
        if (!second) second = repo.commit("main", "second");
        return { passed: true };
      },
    });
    assert.equal(await h.land(), "landed");
    assert.equal(h.job.status, "landed");
    const head = repo.git("rev-parse", "main");
    assert.deepEqual(h.verified, [repo.git("rev-parse", "main^1"), head]);
    assert.equal(
      repo.git("rev-parse", "main^1^1", "main^1^2", "main^2"),
      [repo.reviewed, first, second].join("\n"),
    );
    assert.equal(
      repo.git("log", "-1", "--format=%s", "main"),
      "Merge main into toddler/local-1",
    );
    assert.equal(repo.git("rev-parse", "HEAD"), head);
    assert.equal(repo.git("status", "--porcelain"), "");
    assert.equal(repo.git("worktree", "list").split("\n").length, 1);
  });
});

test("NoneForge: landing succeeds past unrelated uncommitted edits, which are untouched", async () => {
  await withRepo(async (repo) => {
    writeFileSync(join(repo.root, ".gitignore"), "ignored\n");
    repo.git("add", ".gitignore");
    repo.git("commit", "-qm", "ignore");
    repo.git("branch", "-f", "toddler/local-1", "main");
    const reviewed = repo.commit("toddler/local-1", "work");
    repo.git("checkout", "-q", "main");
    writeFileSync(join(repo.root, "base"), "dirty");
    writeFileSync(join(repo.root, "untracked"), "mine");
    writeFileSync(join(repo.root, "ignored"), "x");
    writeFileSync(join(repo.root, "staged"), "s");
    repo.git("add", "staged");
    const status = repo.git("status", "--porcelain");
    const h = build(repo, { job: { reviewedSha: reviewed } });
    assert.equal(await h.land(), "landed");
    assert.equal(repo.git("rev-parse", "main"), reviewed);
    assert.equal(repo.git("status", "--porcelain"), status);
    assert.equal(readFileSync(join(repo.root, "base"), "utf8"), "dirty");
    assert.equal(readFileSync(join(repo.root, "untracked"), "utf8"), "mine");
  });
});

test("NoneForge preserves ignored files that an incoming commit tracks", async () => {
  await withRepo(async (repo) => {
    repo.git("config", "core.excludesfile", join(repo.top, "excludes"));
    writeFileSync(join(repo.top, "excludes"), "work\n");
    writeFileSync(join(repo.root, "work"), "mine");
    const result = await new NoneForge(repo.root).deliver({
      base: "main",
      sha: repo.reviewed,
      branch: "toddler/local-1",
      issue: 1,
      title: "",
      body: "",
    });
    assert.equal(result.state, "uncommitted");
    assert.equal(readFileSync(join(repo.root, "work"), "utf8"), "mine");
  });
});

test("NoneForge detects staged paths with leading spaces", async () => {
  await withRepo(async (repo) => {
    repo.git("checkout", "-q", "toddler/local-1");
    writeFileSync(join(repo.root, " a"), "incoming a");
    writeFileSync(join(repo.root, " b"), "incoming b");
    repo.git("add", " a", " b");
    repo.git("commit", "-qm", "spaced paths");
    const sha = repo.git("rev-parse", "HEAD");
    repo.git("checkout", "-q", "main");
    writeFileSync(join(repo.root, " b"), "incoming b");
    repo.git("add", " b");
    const result = await new NoneForge(repo.root).deliver({
      base: "main",
      sha,
      branch: "toddler/local-1",
      issue: 1,
      title: "",
      body: "",
    });
    assert.deepEqual(result, { state: "uncommitted", paths: [" b"] });
    assert.equal(repo.git("diff", "--cached", "--name-only"), "b");
  });
});

test("NoneForge: an overlapping edit makes the job wait, and it lands once the edit is discarded", async () => {
  await withRepo(async (repo) => {
    writeFileSync(join(repo.root, "work"), "mine"); // untracked, but the landing adds `work`
    const before = repo.git("rev-parse", "main");
    let seen: Map<number, string[]> | undefined;
    const h = build(repo, {
      wait: async (_ms, _signal) => {
        seen = new Map(h.landing.uncommitted);
        assert.equal(repo.git("rev-parse", "main"), before);
        assert.equal(readFileSync(join(repo.root, "work"), "utf8"), "mine");
        rmSync(join(repo.root, "work"));
      },
    });
    assert.equal(await h.land(), "landed");
    assert.deepEqual([...seen!], [[1, ["work"]]]);
    assert.equal(h.landing.uncommitted.size, 0);
    assert.equal(repo.git("rev-parse", "main"), repo.reviewed);
  });
});

test("close commit: added once on reviewedSha, then a chain of two host merges lands", async () => {
  await withRepo(async (repo) => {
    const reviewed = withIssue(repo, "open");
    const merges: string[] = [];
    const h = build(repo, {
      tracker: new FilesTracker(repo.root, command),
      job: { reviewedSha: reviewed },
      verify: () => {
        // The base moves again during the first verify, so two host merges stack on the close commit.
        if (!merges.length) merges.push(repo.commit("main", "m0"));
        return { passed: true };
      },
    });
    repo.commit("main", "first");
    assert.equal(await h.land(), "landed");
    assert.equal(h.verified.length, 2);
    const close = repo.git("rev-parse", "main^1^1");
    assert.equal(repo.git("rev-parse", `${close}^`), reviewed);
    assert.equal(
      repo.git("log", "-1", "--format=%s %ae %P", close),
      `Close local issue 1 t@example.com ${reviewed}`,
    );
    assert.equal(
      repo.git("show", `main:${issueFile}`),
      "---\ntitle: Thing\nstatus: closed\nblocked_by: []\n---\nBody status: open",
    );
    assert.equal(
      repo
        .git("log", "--format=%s", "main")
        .split("\n")
        .filter((s) => s.startsWith("Close")).length,
      1,
    );
    assert.equal(repo.git("worktree", "list").split("\n").length, 1);
  });
});

test("the Tracker's close SHA is the one merged and delivered; a refused close needs attention", async () => {
  await withRepo(async (repo) => {
    repo.git("checkout", "-qb", "closing", repo.reviewed);
    const closed = repo.commit("closing", "closed-marker");
    repo.git("checkout", "-q", "main");
    const asked: unknown[][] = [];
    const h = build(repo, {
      tracker: {
        requestReference: () => ({ ref: "local issue 1", closes: "" }),
        close: async (...args: unknown[]) => {
          asked.push(args);
          return closed;
        },
      } as unknown as Tracker,
    });
    assert.equal(await h.land(), "landed");
    assert.deepEqual(asked.slice(0, 1), [[1, repo.reviewed]]);
    assert.equal(repo.git("rev-parse", "main"), closed);
  });
  await withRepo(async (repo) => {
    const before = repo.git("rev-parse", "main");
    const h = build(repo, {
      tracker: {
        requestReference: () => ({ ref: "local issue 1", closes: "" }),
        close: async () => {
          throw new CloseRefused("not a regular file inside the repository");
        },
      } as unknown as Tracker,
    });
    await assert.rejects(h.land(), attention("refused", /not a regular file/));
    assert.equal(repo.git("rev-parse", "main"), before);
  });
});

test("a git failure while the Tracker closes is a host fault", async () => {
  await withRepo(async (repo) => {
    const h = build(repo, {
      tracker: {
        requestReference: () => ({ ref: "local issue 1", closes: "" }),
        close: async () => {
          throw new Error("fatal: worktree add failed");
        },
      } as unknown as Tracker,
    });
    await assert.rejects(
      h.land(),
      (error) =>
        error instanceof HostError && /worktree add failed/.test(error.message),
    );
    assert.equal(h.job.attention, undefined);
  });
});

test("chain proof: a foreign commit or a hand-edited merge refuses the publish", async () => {
  for (const tamper of ["foreign commit", "hand-edited merge"] as const) {
    await withRepo(async (repo) => {
      const before = repo.commit("main", "first");
      repo.git("checkout", "-qb", "evil", repo.reviewed);
      if (tamper === "foreign commit") {
        repo.commit("evil", "sneak");
        repo.git(
          "merge",
          "-q",
          "--no-ff",
          "-m",
          "Merge main into toddler/local-1",
          "main",
        );
      } else {
        repo.git("merge", "-q", "--no-ff", "--no-commit", "main");
        writeFileSync(join(repo.root, "work"), "edited");
        repo.git("commit", "-qam", "Merge main into toddler/local-1");
      }
      const evil = repo.git("rev-parse", "HEAD");
      repo.git("checkout", "-q", "main");
      // The host merge lands on the tampered commit instead of a clean merge.
      const h = build(repo, {
        gitCommand: async (file, _args, options) =>
          command(file, ["reset", "--hard", evil], options),
      });
      await assert.rejects(
        h.land(),
        attention("refused", /neither the reviewed work/),
      );
      assert.equal(repo.git("rev-parse", "main"), before);
    });
  }
});

test("a refused delivery is needs attention and the job stays approved", async () => {
  await withRepo(async (repo) => {
    const { forge } = scripted(repo, ["none"]);
    forge.deliver = async () => ({
      state: "refused",
      reason: "Could not enable auto-merge on url: auto-merge is not allowed",
    });
    const h = build(repo, { forge });
    await assert.rejects(
      h.land(),
      attention("refused", /auto-merge is not allowed/),
    );
    assert.equal(h.job.status, "approved");
  });
});

test("fake forge: each forge needs-attention reason stops landing at once", async () => {
  for (const [polled, reason, detail] of [
    ["closed", "request-closed", `${PR} was closed`],
    ["review-required", "review-required", `${PR} requires a human review`],
    ["auto-merge-off", "auto-merge-off", `auto-merge was turned off on ${PR}`],
  ] as const) {
    await withRepo(async (repo) => {
      const { forge, delivered } = scripted(repo, ["none", "waiting", polled]);
      const h = build(repo, { forge });
      await assert.rejects(
        h.land(),
        (error) =>
          attention(reason)(error) && (error as Error).message === detail,
      );
      assert.equal(h.job.status, "landing");
      assert.equal(delivered.length, 1);
    });
  }
});

test("fake forge: ci-failed is a merge fix from the pushed head with check names and tails", async () => {
  await withRepo(async (repo) => {
    const checks = [
      {
        name: "test",
        link: "https://github.com/o/r/actions/runs/7/job/42",
        tail: "not ok 1 - adds",
      },
      { name: "ci/external", link: "https://ci.example/9" },
    ];
    // A host merge was pushed in an earlier run; landing resumes from it.
    const pushed = hostMerge(repo);
    const script: Polled[] = [
      { state: "waiting" },
      { state: "ci-failed", checks },
    ];
    const { forge, polledShas } = scripted(repo, []);
    forge.poll = async ({ sha }) => {
      polledShas.push(sha);
      return script.shift()!;
    };
    const h = build(repo, { forge, job: { deliveredSha: pushed } });
    assert.equal(await h.land(), "merge-fix");
    assert.deepEqual(polledShas, [pushed, pushed]);
    assert.equal(h.job.status, "implementation");
    assert.equal(h.job.mergeFixRounds, 1);
    assert.deepEqual(h.job.mergeFix, {
      trigger: "ci-failed",
      checks,
      from: pushed,
    });
  });
});

test("fake forge: landing polls every landingPollSeconds and an interrupt ends the wait at once", async () => {
  await withRepo(async (repo) => {
    const { forge } = scripted(repo, ["none", "waiting", "waiting"]);
    let waiting!: () => void;
    const ready = new Promise<void>((resolve) => (waiting = resolve));
    let given: AbortSignal | undefined;
    const h = build(repo, {
      forge,
      config: { landingPollSeconds: 15 },
      wait: (_ms, signal) => {
        given = signal;
        waiting();
        return new Promise((resolve) =>
          signal!.addEventListener("abort", () => resolve()),
        );
      },
    });
    const landing = h.land();
    await ready;
    h.abort.abort();
    assert.equal(await landing, undefined);
    assert.equal(given, h.abort.signal);
    assert.deepEqual(h.waits, [15_000]);
    assert.equal(h.job.status, "landing");
    assert.equal(h.job.attention, undefined);
  });
});

const HOUR = 3_600_000;
test("fake forge: a request waiting 3 h online needs attention as landing-stuck with its link", async () => {
  await withRepo(async (repo) => {
    const { forge } = scripted(repo, ["none", ...Array(200).fill("waiting")]);
    const h = build(repo, { forge, config: { landingPollSeconds: 60 } });
    await assert.rejects(h.land(), attention("landing-stuck", /pull\/1/));
    assert.equal(h.waits.length, 180);
  });
});

test("fake forge: a failed poll at the landing limit is no verdict and does not flag landing-stuck", async () => {
  await withRepo(async (repo) => {
    const { forge } = scripted(repo, ["none", ...Array(179).fill("waiting")]);
    const scriptedPoll = forge.poll;
    let calls = 0;
    forge.poll = async (input) => {
      calls++;
      if (calls === 181) throw new Error("network down");
      if (calls === 182) return { state: "landed" } as Polled;
      return scriptedPoll(input);
    };
    const h = build(repo, { forge, config: { landingPollSeconds: 60 } });
    await h.land();
    assert.equal(calls, 182);
    assert.equal(h.job.attention, undefined);
  });
});

test("fake forge: offline time is not counted toward the landing limit", async () => {
  await withRepo(async (repo) => {
    const { forge } = scripted(repo, ["none", ...Array(200).fill("waiting")]);
    let away = false;
    const h = build(repo, {
      forge,
      config: { landingPollSeconds: 60 },
      waitOpen: async () => {
        if (away || h.waits.length !== 100) return;
        away = true;
        h.time.skew += 5 * HOUR; // the network was away
      },
    });
    await assert.rejects(h.land(), attention("landing-stuck"));
    assert.equal(h.waits.length, 180); // 100 + 80 online polls, not cut short by the 5 h away
  });
});

test("fake forge: a merge fix delivery restarts the landing clock", async () => {
  await withRepo(async (repo) => {
    const { forge, delivered } = scripted(repo, [
      "none",
      ...Array(150).fill("waiting"),
      "behind",
      ...Array(150).fill("waiting"),
      "landed",
    ]);
    const h = build(repo, { forge, config: { landingPollSeconds: 60 } });
    assert.equal(await h.land(), "landed");
    assert.equal(delivered.length, 2);
    assert.equal(h.waits.length, 302);
  });
});

// behind (or a forge conflict) → host merge → verify → the merged SHA delivered; other work reaches the remote base meanwhile.
async function behind(
  outcome: "pass" | "verify fails" | "conflict",
  output = "not ok 1 - merged result broke",
  timingPath?: string,
) {
  const repo = landingRepo();
  try {
    const { forge, delivered } = scripted(
      repo,
      // A forge conflict takes the same host merge path as behind.
      ["none", outcome === "conflict" ? "conflict" : "behind", "landed"],
      (state) => {
        if (state === "behind" || state === "conflict")
          repo.git("push", "-q", "origin", "other:main");
      },
    );
    repo.git("checkout", "-qb", "other", "main");
    const moved = repo.commit(
      "other",
      outcome === "conflict" ? "work" : "other",
      "theirs",
    );
    repo.git("checkout", "-q", "main");
    const h = build(repo, {
      forge,
      config: { forge: "github", issues: "forge" },
      timingPath,
      job: { baseSha: repo.git("rev-parse", "main") },
      verify: () =>
        outcome === "verify fails"
          ? { passed: false, output }
          : { passed: true },
    });
    const event = await h.land();
    assert.equal(delivered[0], repo.reviewed);
    assert.equal(repo.git("worktree", "list").split("\n").length, 1);
    return { event, h, delivered, moved, repo };
  } finally {
    rmSync(repo.top, { recursive: true, force: true });
  }
}
test("fake forge: behind means a host merge and verify with no agent, then the merged SHA is delivered", async () => {
  const pass = await behind("pass");
  const merged = pass.delivered[1];
  assert.equal(pass.event, "landed");
  assert.equal(pass.h.job.status, "landed");
  assert.equal(pass.delivered.length, 2);
  assert.deepEqual(pass.h.verified, [merged]);
});
test("fake forge: a conflicting host merge or a failing verify is a merge fix round, and nothing more is delivered", async () => {
  const conflict = await behind("conflict");
  assert.equal(conflict.event, "merge-fix");
  assert.equal(conflict.delivered.length, 1);
  assert.equal(conflict.h.job.status, "implementation");
  assert.equal(conflict.h.job.attention, undefined);
  assert.equal(conflict.h.job.mergeFixRounds, 1);
  assert.deepEqual(conflict.h.job.mergeFix, {
    trigger: "conflict",
    base: conflict.moved,
  });
  const failed = await behind("verify fails");
  assert.equal(failed.event, "merge-fix");
  assert.equal(failed.delivered.length, 1);
  assert.equal(failed.h.job.status, "implementation");
  assert.deepEqual(failed.h.job.mergeFix, {
    trigger: "verify",
    base: failed.moved,
    output: "not ok 1 - merged result broke",
  });
});

test("a long verify failure keeps its last lines in the merge fix output", async () => {
  const output =
    Array.from(
      { length: 60 },
      (_, i) => `  ok ${i + 1} some test name here`,
    ).join("\n") +
    "\nnot ok 61 - the actual failure\nAssertionError: expected 1 to equal 2";
  const { h } = await behind("verify fails", verifyTail(output));
  const kept = h.job.mergeFix!.output!;
  assert.ok(kept.length > 1000);
  assert.equal(kept.split("\n").length, output.split("\n").length);
  assert.match(kept, /  ok 60 some test name here\nAssertionError/);
  assert.ok(kept.endsWith("AssertionError: expected 1 to equal 2"));
});

test("a merge fix keeps an early verify failure and the summary", async () => {
  const output = [
    "not ok 1 - early failure",
    "  ---",
    "  error: boom",
    "  ...",
    ...Array.from({ length: 3000 }, (_, i) => `ok ${i + 2} - passed`),
    "# fail 1",
  ].join("\n");
  const { h } = await behind("verify fails", verifyTail(output));
  const kept = h.job.mergeFix!.output!;
  assert.ok(
    kept.startsWith("not ok 1 - early failure\n  ---\n  error: boom\n  ...\n"),
  );
  assert.ok(kept.endsWith("ok 3001 - passed\n# fail 1"));
});

test("merge fix caps: past maxMergeFixRounds landing throws merge-fix-cap and delivers nothing more", async () => {
  await withRepo(async (repo) => {
    const { forge, delivered } = scripted(repo, ["ci-failed"]);
    const h = build(repo, {
      forge,
      config: { maxMergeFixRounds: 2 },
      job: { mergeFixRounds: 2 },
    });
    await assert.rejects(h.land(), attention("merge-fix-cap"));
    assert.equal(h.job.status, "approved");
    assert.equal(h.job.mergeFixRounds, 2);
    assert.deepEqual(delivered, []);
  });
});

test("merge fix cap includes the failing verify output in attention detail", async () => {
  await withRepo(async (repo) => {
    const { forge } = scripted(repo, ["none", "behind"], (state) => {
      if (state === "behind") repo.git("push", "-q", "origin", "other:main");
    });
    repo.git("checkout", "-qb", "other", "main");
    repo.commit("other", "other", "theirs");
    repo.git("checkout", "-q", "main");
    const h = build(repo, {
      forge,
      config: { forge: "github", issues: "forge", maxMergeFixRounds: 1 },
      job: { mergeFixRounds: 1 },
      verify: () => ({
        passed: false,
        output: "not ok 1 - merge failure\n# fail 1",
      }),
    });
    await assert.rejects(
      h.land(),
      attention("merge-fix-cap", /not ok 1 - merge failure[\s\S]*# fail 1/),
    );
  });
});

test("merge fix cap preserves the attention detail for non-TAP verify failures", async () => {
  await withRepo(async (repo) => {
    const { forge } = scripted(repo, ["none", "behind"], (state) => {
      if (state === "behind") repo.git("push", "-q", "origin", "other:main");
    });
    repo.git("checkout", "-qb", "other", "main");
    repo.commit("other", "other", "theirs");
    repo.git("checkout", "-q", "main");
    const h = build(repo, {
      forge,
      config: { forge: "github", issues: "forge", maxMergeFixRounds: 1 },
      job: { mergeFixRounds: 1 },
      verify: () => ({ passed: false, output: "sh: make: command not found" }),
    });
    await assert.rejects(
      h.land(),
      (error: unknown) =>
        attention("merge-fix-cap")(error) &&
        (error as Error).message ===
          "Merge fix round limit reached (verify); needs human attention",
    );
  });
});

// Real git with a scripted GitHubForge.poll over raw `gh` JSON; deliver is recorded and moves the PR head,
// and the first poll wait lets auto-merge land it.
function githubLanding(
  repo: LandingRepo,
  head: string,
  job: Partial<Job> = {},
) {
  let merged = false;
  const github = new GitHubForge(
    repo.root,
    { ...config, forge: "github", issues: "forge" },
    command,
    async (_file, args = []) => {
      assert.deepEqual(args.slice(0, 2), ["pr", "list"]);
      return JSON.stringify(
        merged
          ? [{ url: "pr", state: "MERGED" }]
          : [
              {
                url: "pr",
                state: "OPEN",
                headRefOid: head,
                mergeable: "MERGEABLE",
                mergeStateStatus: "BLOCKED",
                reviewDecision: "APPROVED",
                autoMergeRequest: { mergeMethod: "MERGE" },
                statusCheckRollup: [],
              },
            ],
      );
    },
  );
  const delivered: string[] = [];
  github.base = async (branch = "main") => {
    repo.git("fetch", "-q", "origin", branch);
    return { branch, ref: `origin/${branch}` };
  };
  github.deliver = async (input) => {
    delivered.push(input.sha);
    head = input.sha;
    return { state: "waiting", url: "pr" };
  };
  const h = build(repo, {
    forge: github,
    config: { forge: "github", issues: "forge" },
    job: { status: "landing", ...job },
    wait: async () => {
      merged = true;
    },
  });
  return { ...h, delivered };
}

test("GitHub head: an older push of toddler's own is delivered over, never refused", async () => {
  for (const scenario of ["after a merge fix round", "after a failed push"]) {
    await withRepo(async (repo) => {
      let job: Partial<Job>, expected: string;
      if (scenario === "after a merge fix round") {
        // The PR still shows the earlier push; the round's approved head builds on it.
        const fixed = repo.commit("toddler/local-1", "fix");
        repo.git("checkout", "-q", "main");
        job = { reviewedSha: fixed, deliveredSha: repo.reviewed };
        expected = fixed;
      } else {
        // deliveredSha was saved, then the push failed: the PR still shows the reviewed SHA.
        expected = hostMerge(repo);
        job = { deliveredSha: expected };
      }
      const h = githubLanding(repo, repo.reviewed, job);
      assert.equal(await h.land(), "landed");
      assert.equal(h.job.attention, undefined);
      assert.deepEqual(h.delivered, [expected]);
    });
  }
});

test("GitHub head: an unrecorded proven host push is adopted without pushing again", async () => {
  await withRepo(async (repo) => {
    const merge = hostMerge(repo);
    const h = githubLanding(repo, merge);
    assert.equal(await h.land(), "landed");
    assert.deepEqual(h.delivered, []);
    assert.equal(h.job.deliveredSha, merge);
  });
});

test("GitHub head: someone else's push is refused needs attention", async () => {
  for (const scenario of ["on top of the reviewed work", "unknown here"]) {
    await withRepo(async (repo) => {
      let head = "f".repeat(40);
      if (scenario === "on top of the reviewed work") {
        repo.git("checkout", "-qb", "evil", repo.reviewed);
        head = repo.commit("evil", "sneak");
        repo.git("checkout", "-q", "main");
      }
      const h = githubLanding(repo, head);
      await assert.rejects(h.land(), attention("refused"));
      assert.deepEqual(h.delivered, []);
      assert.equal(h.job.status, "landing");
    });
  }
});

test("files tracker: a merge fix round starts from the pushed close commit, so the next push fast-forwards and no second close commit is added", async () => {
  await withRepo(async (repo) => {
    const reviewed = withIssue(repo, "open");
    repo.git("checkout", "-qb", "other", "main");
    const moved = repo.commit("other", "work", "theirs");
    repo.git("checkout", "-q", "main");
    const { forge, delivered } = scripted(repo, ["none", "behind"], (state) => {
      if (state === "behind") repo.git("push", "-q", "origin", "other:main");
    });
    const h = build(repo, {
      forge,
      config: { forge: "github", issues: "files" },
      tracker: new FilesTracker(repo.root, command),
      job: { reviewedSha: reviewed },
    });
    assert.equal(await h.land(), "merge-fix");
    assert.equal(delivered.length, 1);
    const [close] = delivered;
    assert.equal(
      repo.git("log", "-1", "--format=%s %P", close),
      `Close local issue 1 ${reviewed}`,
    );
    assert.deepEqual(h.job.mergeFix, {
      trigger: "conflict",
      base: moved,
      from: close,
    });
    assert.equal(h.job.status, "implementation");
    assert.equal(
      repo
        .git("log", "--format=%s", close)
        .split("\n")
        .filter((s) => s.startsWith("Close")).length,
      1,
    );
  });
});

test("fake forge: a resumed job re-polls first; none delivers again, landed is done", async () => {
  for (const first of ["none", "landed"] as const) {
    await withRepo(async (repo) => {
      const { forge, delivered, polledShas } = scripted(repo, [
        first,
        "landed",
      ]);
      const h = build(repo, { forge, job: { status: "landing", pr: PR } });
      await h.land();
      assert.equal(polledShas[0], repo.reviewed);
      assert.deepEqual(delivered, first === "none" ? [repo.reviewed] : []);
      assert.equal(h.job.status, "landed");
    });
  }
});

test("recheck: an approved request without auto-merge is re-polled and a hand merge lands it", async () => {
  for (const polled of ["waiting", "landed"] as const) {
    await withRepo(async (repo) => {
      const { forge } = scripted(repo, [polled]);
      const h = build(repo, {
        forge,
        config: { landing: "hold" },
        job: { status: "approved", pr: PR },
      });
      await h.landing.recheck();
      assert.equal(h.job.status, polled === "landed" ? "landed" : "approved");
      assert.deepEqual(
        [...h.store.landedThisRun],
        polled === "landed" ? [1] : [],
      );
    });
  }
});

test("recheck ignores a landed result after cancellation", async () => {
  await withRepo(async (repo) => {
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { forge } = scripted(repo, ["landed"]);
    const poll = forge.poll.bind(forge);
    forge.poll = async (input) => {
      started();
      await blocked;
      return poll(input);
    };
    const h = build(repo, {
      forge,
      config: { landing: "hold" },
      job: { status: "approved", pr: PR },
    });
    const controller = new AbortController();
    const check = h.landing.recheck(controller.signal);
    await waiting;
    controller.abort();
    release();
    await check;
    assert.equal(h.job.status, "approved");
    assert.deepEqual([...h.store.landedThisRun], []);
  });
});

test("the landed size after a merge fix round is measured against the newer base, not upstream changes", async () => {
  await withRepo(async (repo) => {
    const oldBase = repo.git("rev-parse", "main");
    const merged = hostMerge(repo); // main moved by "other"; reviewed work merged with it
    const newBase = repo.git("rev-parse", "main");
    const dir = mkdtempSync(join(tmpdir(), "toddler-landing-size-"));
    const path = join(dir, "t.jsonl");
    const { forge } = scripted(repo, ["landed"]);
    const h = build(repo, {
      forge,
      job: { baseSha: oldBase, sizeBase: newBase, reviewedSha: merged },
      timingPath: path,
    });
    await h.land();
    const landed = readFileSync(path, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .find((line) => line.event === "landed");
    assert.equal(landed.files, 1); // work only; "other" is upstream's
  });
});

test("landing writes spans for the host merge and verify with their results, and the landed line with the change size", async () => {
  for (const outcome of ["pass", "verify fails", "conflict"] as const) {
    const dir = mkdtempSync(join(tmpdir(), "toddler-landing-timing-"));
    const path = join(dir, "t.jsonl");
    const { event } = await behind(outcome, undefined, path);
    const got = readFileSync(path, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const spans = got
      .filter((line) => /^(host-merge|verify)-end$/.test(line.event))
      .map((line) => [line.event, line.result]);
    assert.deepEqual(
      spans,
      outcome === "conflict"
        ? [["host-merge-end", "conflict"]]
        : [
            ["host-merge-end", "merged"],
            ["verify-end", outcome === "pass" ? "passed" : "failed"],
          ],
    );
    if (event === "landed") {
      const landed = got.find((line) => line.event === "landed");
      assert.equal(landed.files, 1);
      assert.equal(typeof landed.added, "number");
      assert.equal(typeof landed.removed, "number");
      assert.equal(landed.v, 1);
    }
  }
});

// Landing push on a real repo and bare remote: the real GitHubForge with a recording gh.
function pushLanding(repo: LandingRepo, mergeMethod?: Config["mergeMethod"]) {
  const gh: string[][] = [];
  const forge = new GitHubForge(
    repo.root,
    {
      ...config,
      forge: "github",
      issues: "forge",
      landing: "push",
      mergeMethod,
    },
    command,
    async (_file, args = []) => {
      gh.push(args);
      return "";
    },
  );
  const h = build(repo, {
    forge,
    config: { forge: "github", issues: "forge", landing: "push", mergeMethod },
    job: { baseSha: repo.git("rev-parse", "main") },
  });
  const remoteMain = () => {
    repo.git("fetch", "-q", "origin");
    return repo.git("rev-parse", "origin/main");
  };
  return { ...h, gh, forge, remoteMain };
}

test("landing push: the commit is on the base, no request is opened, the issue is closed and the branch stays", async () => {
  await withRepo(async (repo) => {
    const h = pushLanding(repo);
    assert.equal(await h.land(), "landed");
    assert.equal(h.job.status, "landed");
    assert.equal(h.remoteMain(), repo.reviewed);
    assert.deepEqual(h.gh, [["issue", "close", "1", "--repo", "example/repo"]]);
    assert.equal(h.job.pr, undefined);
    assert.equal(repo.git("rev-parse", "toddler/local-1"), repo.reviewed);
    assert.deepEqual(h.verified, [], "nothing to merge, nothing to verify");
  });
});

test("landing push: a moved base is merged in by the host with no agent, then pushed", async () => {
  await withRepo(async (repo) => {
    const h = pushLanding(repo);
    repo.commit("main", "other");
    repo.git("push", "-q", "origin", "main");
    assert.equal(await h.land(), "landed");
    const landed = h.remoteMain();
    assert.notEqual(landed, repo.reviewed);
    assert.equal(repo.git("rev-parse", `${landed}^1`), repo.reviewed);
    assert.deepEqual(h.verified, [landed]);
    assert.equal(h.job.mergeFixRounds, 0);
    assert.equal(h.job.status, "landed");
  });
});

test("landing push: a conflict with the base is a merge fix round and nothing is pushed", async () => {
  await withRepo(async (repo) => {
    const h = pushLanding(repo);
    repo.git("checkout", "-qb", "other", "main");
    const theirs = repo.commit("other", "work", "theirs");
    repo.git("push", "-q", "origin", "other:main");
    repo.git("checkout", "-q", "main");
    assert.equal(await h.land(), "merge-fix");
    assert.equal(h.job.status, "implementation");
    assert.equal(h.job.mergeFixRounds, 1);
    assert.deepEqual(h.job.mergeFix, { trigger: "conflict", base: theirs });
    assert.equal(h.remoteMain(), theirs);
    assert.deepEqual(h.gh, []);
  });
});

test("landing push with squash: the base gets one commit for the issue, verified and pushed as that exact sha", async () => {
  await withRepo(async (repo) => {
    repo.commit("toddler/local-1", "work2");
    const reviewed = repo.git("rev-parse", "toddler/local-1");
    const h = pushLanding(repo, "squash");
    h.job.reviewedSha = reviewed;
    repo.commit("main", "other");
    repo.git("push", "-q", "origin", "main");
    const before = h.remoteMain();
    assert.equal(await h.land(), "landed");
    const landed = h.remoteMain();
    assert.equal(repo.git("rev-list", "--count", `${before}..${landed}`), "1");
    assert.equal(
      repo.git("rev-list", "--parents", "-n1", landed).split(" ").length,
      2,
    );
    assert.equal(repo.git("rev-parse", `${landed}^1`), before);
    assert.match(
      repo.git("log", "-1", "--format=%s", landed),
      /^Fix .*Issue 1/,
    );
    assert.equal(
      repo.git("rev-parse", `${landed}^{tree}`),
      repo.git(
        "rev-parse",
        `${repo.git("merge-tree", "--write-tree", before, reviewed).split("\n")[0]}`,
      ),
    );
    assert.ok(h.verified.includes(landed), "the rebuilt sha is verified");
    assert.equal(h.job.status, "landed");
  });
});

test("landing push with rebase: the issue's commits land linearly and the tree is the reviewed tree plus the base", async () => {
  await withRepo(async (repo) => {
    repo.commit("toddler/local-1", "work2");
    const reviewed = repo.git("rev-parse", "toddler/local-1");
    const h = pushLanding(repo, "rebase");
    h.job.reviewedSha = reviewed;
    repo.commit("main", "other");
    repo.git("push", "-q", "origin", "main");
    const before = h.remoteMain();
    assert.equal(await h.land(), "landed");
    const landed = h.remoteMain();
    assert.equal(repo.git("rev-list", "--count", `${before}..${landed}`), "2");
    assert.equal(
      repo.git("rev-list", "--merges", "--count", `${before}..${landed}`),
      "0",
    );
    assert.deepEqual(h.verified.slice(-1), [landed]);
    assert.equal(
      repo.git("rev-parse", `${landed}^{tree}`),
      repo.git("merge-tree", "--write-tree", before, reviewed).split("\n")[0],
    );
  });
});

test("landing push with squash: the rebuilt sha is saved before the push, so polls look for it", async () => {
  await withRepo(async (repo) => {
    repo.commit("toddler/local-1", "work2");
    const h = pushLanding(repo, "squash");
    h.job.reviewedSha = repo.git("rev-parse", "toddler/local-1");
    repo.commit("main", "other");
    repo.git("push", "-q", "origin", "main");
    const deliver = h.forge.deliver.bind(h.forge);
    let saved: string | undefined;
    h.forge.deliver = async (args) => {
      saved = h.job.rebuiltSha;
      return deliver(args);
    };
    assert.equal(await h.land(), "landed");
    assert.equal(saved, h.remoteMain());
    assert.notEqual(saved, h.job.reviewedSha);
  });
});

test("landing push with merge: the base gets a merge commit of the branch", async () => {
  await withRepo(async (repo) => {
    const h = pushLanding(repo, "merge");
    assert.equal(await h.land(), "landed");
    const landed = h.remoteMain();
    assert.equal(repo.git("rev-parse", `${landed}^2`), repo.reviewed);
  });
});

test("landing push with squash or rebase: a conflict with the base is a merge fix round on the same count", async () => {
  for (const method of ["squash", "rebase"] as const) {
    await withRepo(async (repo) => {
      const h = pushLanding(repo, method);
      repo.git("checkout", "-qb", "other", "main");
      const theirs = repo.commit("other", "work", "theirs");
      repo.git("push", "-q", "origin", "other:main");
      repo.git("checkout", "-q", "main");
      assert.equal(await h.land(), "merge-fix");
      assert.equal(h.job.mergeFixRounds, 1);
      assert.deepEqual(h.job.mergeFix, { trigger: "conflict", base: theirs });
      assert.equal(h.remoteMain(), theirs);
    });
  }
});

const rebuildDeps = (repo: LandingRepo) =>
  ({
    project: {
      git: (args: string[], cwd = repo.root) => command("git", args, { cwd }),
      gitCommand: command,
    },
  }) as unknown as Parameters<typeof rebuild>[0];

test("rebuild with rebase: a branch that settled a conflict in a merge commit lands as one linear commit of the proven tree, not merge history", async () => {
  await withRepo(async (repo) => {
    repo.git("checkout", "-qb", "other", "main");
    const theirs = repo.commit("other", "work", "theirs");
    repo.git("checkout", "-q", "toddler/local-1");
    repo.git("merge", "--no-ff", "-X", "ours", "-m", "settle", theirs);
    const sha = repo.git("rev-parse", "HEAD");
    const job = { branch: "toddler/local-1", baseBranch: "main" } as Job;
    const landed = await rebuild(
      rebuildDeps(repo),
      job,
      "rebase",
      sha,
      theirs,
      "t",
    );
    assert.equal(repo.git("rev-parse", `${landed}^`), theirs);
    assert.equal(
      repo.git("rev-list", "--merges", "--count", `${theirs}..${landed}`),
      "0",
    );
    assert.equal(
      repo.git("rev-parse", `${landed}^{tree}`),
      repo.git("rev-parse", `${sha}^{tree}`),
    );
  });
});

test("rebuild with squash: a base that already holds the issue is returned as it is, with no second commit", async () => {
  await withRepo(async (repo) => {
    const deps = rebuildDeps(repo);
    const job = { branch: "toddler/local-1", baseBranch: "main" } as Job;
    const base = repo.git("rev-parse", "main");
    const first = await rebuild(deps, job, "squash", repo.reviewed, base, "t");
    assert.notEqual(first, base);
    repo.git("update-ref", "refs/heads/main", first);
    assert.equal(
      await rebuild(deps, job, "squash", repo.reviewed, first, "t"),
      first,
    );
  });
});

test("landing push: a base that refuses the push is needs attention with the forge's words, never forced", async () => {
  await withRepo(async (repo) => {
    const h = pushLanding(repo);
    const hook = join(repo.top, "remote/hooks/pre-receive");
    writeFileSync(
      hook,
      "#!/bin/sh\necho 'protected branch hook declined' >&2\nexit 1\n",
    );
    chmodSync(hook, 0o755);
    const before = h.remoteMain();
    await assert.rejects(
      h.land(),
      attention("push-refused", /protected branch hook declined/),
    );
    assert.equal(h.job.status, "approved");
    assert.equal(h.remoteMain(), before);
    assert.equal(repo.git("rev-parse", "toddler/local-1"), repo.reviewed);
    assert.deepEqual(h.gh, []);
  });
});

test("landing push: a hook that mentions non-fast-forward is a refusal, not a moved base", async () => {
  await withRepo(async (repo) => {
    const h = pushLanding(repo);
    const hook = join(repo.top, "remote/hooks/pre-receive");
    writeFileSync(
      hook,
      "#!/bin/sh\necho 'non-fast-forward fetch first, says the hook' >&2\nexit 1\n",
    );
    chmodSync(hook, 0o755);
    await assert.rejects(
      h.land(),
      attention("push-refused", /non-fast-forward fetch first, says the hook/),
    );
    assert.deepEqual(h.gh, []);
  });
});

test("landing push: a hook that mentions a rate limit is still a refusal, pushed once", async () => {
  await withRepo(async (repo) => {
    const h = pushLanding(repo);
    const hook = join(repo.top, "remote/hooks/pre-receive");
    writeFileSync(
      hook,
      "#!/bin/sh\necho x >> \"$0.count\"\necho 'rate limit: no pushes today' >&2\nexit 1\n",
    );
    chmodSync(hook, 0o755);
    await assert.rejects(
      h.land(),
      attention("push-refused", /rate limit: no pushes today/),
    );
    assert.equal(readFileSync(`${hook}.count`, "utf8"), "x\n");
  });
});

test("landing push: polling a landed push leaves closing the issue to landing", async () => {
  await withRepo(async (repo) => {
    const h = pushLanding(repo);
    repo.git("push", "-q", "origin", `${repo.reviewed}:refs/heads/main`);
    const polled = await h.forge.poll({
      branch: "toddler/local-1",
      sha: repo.reviewed,
      base: "main",
    });
    assert.deepEqual(polled, { state: "landed" });
    assert.deepEqual(h.gh, []);
  });
});

test("landing push: pollPush is landed once the sha is on the remote base, else none", async () => {
  await withRepo(async (repo) => {
    const h = pushLanding(repo);
    const poll = () =>
      h.forge.poll({
        branch: "toddler/local-1",
        sha: repo.reviewed,
        base: "main",
      });
    assert.deepEqual(await poll(), { state: "none" });
    repo.git("push", "-q", "origin", `${repo.reviewed}:refs/heads/main`);
    assert.deepEqual(await poll(), { state: "landed" });
  });
});
