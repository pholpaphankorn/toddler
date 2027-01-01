import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, report, isolatedIssues } from "../runner-fixture.ts";
import { fakeSandbox } from "../fakes.ts";
import { GitHubForge, PushFailed } from "../../src/adapters/forge/index.ts";
import {
  StageFailure,
  type Job,
} from "../../src/orchestration/runner/index.ts";
import { defaults, type Config } from "../../src/domain/config/index.ts";

// The real GitHub deliver, with only the git push scripted: failures go through the real classification.
const realDeliver = (push: (n: number) => void) => {
  let pushes = 0;
  const forge = new GitHubForge(
    "/repo",
    {
      ...defaults,
      landing: "request",
      repository: "owner/repo",
      remote: "origin",
    } as Config,
    async () => {
      push(pushes++);
      return "";
    },
    async (_, args = []) => {
      if (args[1] === "list") return "[]";
      if (args[1] === "create") return "https://github.com/owner/repo/pull/1";
      if (args[0] === "api")
        return JSON.stringify({ allow_merge_commit: true });
      if (args[0] === "repo")
        return JSON.stringify({ viewerDefaultMergeMethod: "MERGE" });
      return "";
    },
  );
  return { deliver: forge.deliver.bind(forge), pushes: () => pushes };
};

test("a push failing with ECONNREFUSED does not park the issue and lands once it succeeds", async () => {
  const { runner, state, stage, tracker, forge } = fixture(
    { landing: "request" },
    { sandcastle: fakeSandbox() },
  );
  tracker.issues = async () => [issue(1)];
  const real = realDeliver((n) => {
    if (n < 2) throw new Error("connect ECONNREFUSED 127.0.0.1:443");
  });
  const deliver = forge.deliver;
  forge.deliver = async (input) => {
    const delivered = await real.deliver(input);
    await deliver(input);
    return delivered;
  };
  await runner.run("main");
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(real.pushes(), 3);
});

test("a real remote rejection of the push still needs attention as refused", async () => {
  const { runner, state, stage, tracker, forge } = fixture(
    { landing: "request" },
    { sandcastle: fakeSandbox() },
  );
  tracker.issues = async () => [issue(1)];
  const real = realDeliver(() => {
    throw new Error(
      "! [remote rejected] abc -> main (protected branch hook declined)",
    );
  });
  forge.deliver = real.deliver;
  await runner.run("main");
  assert.equal(state.jobs[1].attention?.reason, "refused");
});

test("a 403 outside a push or merge is not refused", async () => {
  const { runner, state, stage, tracker, forge } = fixture(
    { landing: "request" },
    { sandcastle: fakeSandbox() },
  );
  tracker.issues = async () => [issue(1)];
  forge.deliver = async () => {
    throw new Error("gh: HTTP 403 secondary rate limit");
  };
  await runner.run("main");
  assert.equal(state.jobs[1].attention?.reason, "stage-failed");
});

test("a landing poll that fails twice then succeeds lands the request", async () => {
  const { runner, state, stage, tracker, forge } = fixture(
    { landing: "request" },
    { sandcastle: fakeSandbox() },
  );
  tracker.issues = async () => [issue(1)];
  const poll = forge.poll;
  let failures = 0;
  forge.poll = async (input) => {
    const polled = await poll(input);
    if (polled.state === "none" || failures >= 2) return polled;
    failures++;
    throw new Error("gh: HTTP 502");
  };
  await runner.run("main");
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(failures, 2);
});

test("a network error enabling auto-merge retries the enable instead of parking", async () => {
  const { runner, state, stage, tracker, forge } = fixture(
    { landing: "request" },
    { sandcastle: fakeSandbox() },
  );
  tracker.issues = async () => [issue(1)];
  const deliver = forge.deliver;
  const poll = forge.poll;
  let failed = false;
  let retried = false;
  forge.deliver = async (input) => {
    if (!failed) {
      failed = true;
      throw new PushFailed(new Error("connect ETIMEDOUT"), true);
    }
    retried = true;
    return deliver(input);
  };
  forge.poll = async (input) =>
    failed && !retried ? { state: "auto-merge-off" } : poll(input);
  await runner.run("main");
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(state.jobs[1].status, "landed");
});

test("a push that fails on authentication ends the run at once with the reason", async () => {
  const { runner, stage, tracker, forge } = fixture(
    { landing: "request" },
    { sandcastle: fakeSandbox() },
  );
  tracker.issues = async () => [issue(1)];
  forge.deliver = async () => {
    throw new PushFailed(new Error("fatal: Authentication failed"));
  };
  const outcome = await runner.run("main");
  assert.equal(outcome.stop.kind, "host-error");
  assert.match(
    (outcome.stop as { error: Error }).error.message,
    /login expired.*Authentication failed/,
  );
});

// A stage that fails with each message in turn, then passes.
const failing = (messages: (string | undefined)[]) => {
  let calls = 0;
  return async () => {
    const message = messages[calls++];
    if (message) throw new StageFailure(message, "stage.log", undefined, true);
    return { sha: "reviewed", verification: "ok", stdout: "" };
  };
};

type Sandbox = Record<string, any>;
// Each kind comes from the real Stage over a fake sandcastle that fails once in the matching place.
const failExec = (match: (command: string) => boolean) => (s: Sandbox) => {
  let failed = false;
  s.exec = async (command: string) => {
    const bad = match(command) && !failed;
    if (bad) failed = true;
    return { exitCode: bad ? 1 : 0, stdout: "", stderr: "" };
  };
};
const failRun = (message: string) => (s: Sandbox) => {
  let failed = false;
  const run = s.run;
  s.run = async (options: { name: string }) => {
    if (!failed && !options.name.endsWith("review")) {
      failed = true;
      throw new Error(message);
    }
    return run(options);
  };
};
const kinds: [string, Partial<Config>, (s: Sandbox) => void][] = [
  ["install failure", { install: "npm ci" }, failExec((c) => c === "npm ci")],
  ["setup failure", {}, failExec((c) => c.startsWith("umask"))],
  ["idle timeout", {}, failRun("Idle timeout: no output for 600s")],
  ["non-limit agent error", {}, failRun("Agent error: exploded")],
];

for (const [kind, overrides, arrange] of kinds)
  test(`a real stage ${kind} re-runs the stage and the issue lands`, async () => {
    const agent = (model: string) => ({
      model,
      buildPrintCommand: () => ({ command: "cli", stdin: "" }),
    });
    const sandbox: Sandbox = {
      close: async () => ({}),
      exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      run: async ({ name }: { name: string }) => ({
        stdout: name.endsWith("review") ? report() : "done",
      }),
    };
    arrange(sandbox);
    const { runner, state, tracker } = fixture(overrides, {
      sandcastle: {
        codex: agent,
        claudeCode: agent,
        createSandbox: async ({ branch }: { branch: string }) => ({
          ...sandbox,
          worktreePath: `/fixture/${branch}`,
        }),
      },
    });
    tracker.issues = async () => [issue(1)];
    const outcome = await runner.run("main");
    assert.equal(state.jobs[1].status, "approved");
    assert.equal(state.jobs[1].attention, undefined);
    assert.equal(state.jobs[1].failedStages, 0);
    assert.equal(state.jobs[1].reviewRounds, 0);
    assert.deepEqual(outcome.attention, []);
  });

test("6 failures in a row need attention as stage-failed with the last failure", async () => {
  const { runner, state, tracker, fakeStage } = fixture();
  tracker.issues = async () => [issue(1)];
  let calls = 0;
  fakeStage.impl = async () => {
    throw new StageFailure(`failure ${++calls}`, "stage.log", undefined, true);
  };
  await runner.run("main");
  assert.equal(calls, 6);
  assert.equal(state.jobs[1].attention?.reason, "stage-failed");
  assert.equal(state.jobs[1].attention?.detail, "failure 6");
  assert.equal(state.jobs[1].reviewRounds, 0);
  // A new run retries with a fresh budget.
  state.jobs[1].attention!.at = "2000-01-01";
  await runner.run("main");
  assert.equal(calls, 12);
});

test("a non-plain failure such as a failed verify pauses at once with its log", async () => {
  const { runner, state, tracker, fakeStage } = fixture();
  tracker.issues = async () => [issue(1)];
  let calls = 0;
  fakeStage.impl = async () => {
    calls++;
    throw new StageFailure("Verification failed", "test log");
  };
  await runner.run("main");
  assert.equal(calls, 1);
  assert.equal(state.jobs[1].attention?.reason, "stage-failed");
  assert.equal(state.jobs[1].attention?.detail, "Verification failed");
  assert.equal(state.jobs[1].failedStages ?? 0, 0);
});

test("5 failures, a pass, then 5 more do not need attention", async () => {
  const { runner, state, stage, tracker, fakeStage } = fixture();
  tracker.issues = async () => [issue(1)];
  const impl = failing([
    ...Array(5).fill("boom"),
    undefined,
    ...Array(5).fill("boom"),
  ]);
  let reviews = 0;
  fakeStage.impl = async (_job, _provider, role) => {
    if (role === "implementation") return impl();
    // First review rejects so implementation runs again, then approves.
    return {
      sha: "reviewed",
      verification: "ok",
      stdout: report(reviews++ ? "approved" : "changes_requested"),
    };
  };
  await runner.run("main");
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].reviewRounds, 1);
});

// The real Stage over a scripted worktree: `on` sees every host git call in an issue's worktree (and may throw), `answer` the agent's reply.
const misbehaving = (
  overrides: Partial<Config>,
  on: (args: string[], cwd: string, n: number) => string | undefined,
  answer: (role: string, n: number, prompt: string) => string,
) => {
  const calls: string[] = [];
  const counts: Record<string, number> = {};
  const runs: Record<string, number> = {};
  const prompts: string[] = [];
  const failed: number[] = [];
  const agent = (model: string) => ({
    model,
    buildPrintCommand: () => ({ command: "cli", stdin: "" }),
  });
  const harness = fixture(overrides, {
    git:
      (next) =>
      async (file, args = [], options) => {
        const cwd = options?.cwd ?? "";
        calls.push(`${cwd} ${args.join(" ")}`);
        const key = `${cwd} ${args.join(" ")}`;
        counts[key] = (counts[key] ?? 0) + 1;
        return on(args, cwd, counts[key]) ?? next(file, args, options);
      },
    sandcastle: {
      codex: agent,
      claudeCode: agent,
      createSandbox: async ({ branch }: { branch: string }) => ({
        worktreePath: `/fixture/${branch}`,
        close: async () => ({}),
        exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
        run: async ({ name, prompt }: { name: string; prompt: string }) => {
          const role = name.endsWith("review") ? "review" : "implementation";
          runs[role] = (runs[role] ?? 0) + 1;
          prompts.push(prompt);
          failed.push(harness.state.jobs[1].failedStages ?? 0);
          return { stdout: answer(role, runs[role], prompt) };
        },
      }),
    },
  });
  const { runner, state, tracker } = harness;
  tracker.issues = async () => [issue(1)];
  return { ...harness, calls, runs, prompts, failed };
};
const clean = (role: string) => (role === "review" ? report() : "done");
const landed = (state: Record<number, Job> | { jobs: Record<number, Job> }) =>
  (state as { jobs: Record<number, Job> }).jobs[1];

test("files a reviewer leaves uncommitted are discarded and its verdict is used", async () => {
  let reviewing = false;
  const { runner, state, calls, runs } = misbehaving(
    {},
    (args, cwd) => {
      if (args[0] === "status") return reviewing && cwd ? " M stray.ts" : "";
    },
    (role) => {
      reviewing = role === "review";
      return clean(role);
    },
  );
  await runner.run("main");
  assert.equal(runs.review, 1);
  assert.ok(calls.includes("/fixture/toddler/issue-1 reset --hard reviewed"));
  assert.ok(calls.includes("/fixture/toddler/issue-1 clean -fd"));
  assert.equal(landed(state).status, "approved");
  assert.equal(landed(state).attention, undefined);
});

test("a reviewer that moved commits is reset and the review re-runs without committing", async () => {
  // The first review ends one commit past where it began: the stage's first HEAD read after that agent sees it.
  let moved = false;
  const { runner, state, calls, runs, prompts, failed } = misbehaving(
    {},
    (args, cwd) => {
      if (args.join(" ") === "rev-parse HEAD" && cwd) {
        const head = moved ? "moved" : "reviewed";
        moved = false;
        return head;
      }
    },
    (role, n) => {
      moved = role === "review" && n === 1;
      return clean(role);
    },
  );
  await runner.run("main");
  assert.equal(runs.review, 2);
  assert.ok(calls.includes("/fixture/toddler/issue-1 reset --hard reviewed"));
  assert.match(prompts.at(-1)!, /Do not commit; report findings only/);
  assert.equal(failed.at(-1), 1);
  assert.equal(landed(state).status, "approved");
  assert.equal(landed(state).reviewedSha, "reviewed");
  assert.equal(landed(state).attention, undefined);
});

test("an unparseable review report re-runs the review with the format and the parse error", async () => {
  const { runner, state, runs, prompts, failed } = misbehaving(
    {},
    () => undefined,
    (role, n) => (role === "review" && n === 1 ? "looks fine" : clean(role)),
  );
  await runner.run("main");
  assert.equal(runs.review, 2);
  assert.match(prompts.at(-1)!, /exactly one structured verdict/);
  assert.match(prompts.at(-1)!, /<sandcastle-review>/);
  assert.equal(failed.at(-1), 1);
  assert.equal(landed(state).status, "approved");
});

test("an agent that switched branches is put back and the stage re-runs with a note", async () => {
  let switched = 0;
  const { runner, state, calls, runs, prompts, failed } = misbehaving(
    {},
    (args, cwd) => {
      if (args.join(" ") === "branch --show-current" && cwd && ++switched === 2)
        return "other";
    },
    clean,
  );
  await runner.run("main");
  assert.ok(
    calls.includes("/fixture/toddler/issue-1 checkout -f toddler/issue-1"),
  );
  assert.equal(runs.implementation, 2);
  assert.match(prompts.at(-2)!, /switched branches/);
  assert.equal(failed.at(1), 1);
  assert.equal(landed(state).status, "approved");
});

test("git broken in a worktree costs one stage failure; the worktree is recreated and the run carries on", async () => {
  let broke = 0;
  const { runner, state, calls, runs, failed } = misbehaving(
    {},
    (args, cwd) => {
      if (args.join(" ") === "status --porcelain" && cwd && ++broke === 1)
        throw new Error("fatal: not a git repository");
    },
    clean,
  );
  const outcome = await runner.run("main");
  assert.ok(calls.includes("/fixture/toddler/issue-1 status --porcelain"));
  assert.ok(
    calls.some((call) =>
      call.endsWith(" worktree remove --force /fixture/toddler/issue-1"),
    ),
  );
  assert.equal(runs.implementation, 2);
  assert.equal(failed.at(1), 1);
  assert.equal(landed(state).status, "approved");
  assert.equal(outcome.stop.kind, "no-available-issues");
});

test("a failing merge fix check starts another merge fix round with the check as the note", async () => {
  let behind = 2;
  const { runner, state, tracker, fakeStage } = fixture(
    {
      forge: "none",
      landing: "request",
    },
    {
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args[0] === "merge-base" && args[2] === "base" && behind-- > 0)
            throw Object.assign(new Error("not ancestor"), { code: 1 });
          return next(file, args, options);
        },
    },
  );
  tracker.issues = async () => [issue(1)];
  const prompts: string[] = [];
  const impl = fakeStage.impl;
  fakeStage.impl = async (job, provider, role, prompt) => {
    if (role === "implementation") prompts.push(prompt);
    return impl(job, provider, role, prompt);
  };
  // The verify run alongside the review passes; the first landing verify fails.
  let verifies = 0;
  fakeStage.verify = async () =>
    state.jobs[1].status === "review" || verifies++
      ? { passed: true }
      : { passed: false, output: "check exploded" };
  await runner.run("main");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /check exploded/);
  assert.equal(state.jobs[1].mergeFixRounds, 1);
  assert.equal(state.jobs[1].status, "landed");
});

test("re-entering a job within one run keeps its failedStages", async () => {
  const { runner, state } = fixture();
  const target = issue(1);
  // Two issue loops stand for two runs.
  await isolatedIssues(runner).work(target, "main");
  const job = state.jobs[1];
  job.failedStages = 2;
  const next = isolatedIssues(runner);
  await next.attend(target, job, async () => {});
  assert.equal(job.failedStages, 0);
  job.failedStages = 2;
  await next.attend(target, job, async () => {}); // same run, e.g. after quota returns
  assert.equal(job.failedStages, 2);
});

test("a second run on the same runner gives a job a fresh failure budget", async () => {
  const { runner, state, tracker, fakeStage } = fixture();
  tracker.issues = async () => [issue(1)];
  await runner.run("main");
  // The job is mid-stage with failures counted, as a run that died leaves it.
  Object.assign(state.jobs[1], { status: "implementation", failedStages: 2 });
  const failed: (number | undefined)[] = [];
  const impl = fakeStage.impl;
  fakeStage.impl = async (...stage) => {
    failed.push(state.jobs[1].failedStages);
    return impl(...stage);
  };
  await runner.run("main");
  assert.deepEqual(failed, [0, 0]);
  assert.equal(state.jobs[1].status, "approved");
});

for (const forge of ["github", "none"] as const)
  test(`a runner fixture completes a trivial ${forge} run`, async () => {
    const { runner, state, tracker } = fixture(
      { forge },
      { sandcastle: fakeSandbox() },
    );
    tracker.issues = async () => [issue(1)];
    const outcome = await runner.run("main");
    assert.equal(state.jobs[1].status, "approved");
    assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
  });
