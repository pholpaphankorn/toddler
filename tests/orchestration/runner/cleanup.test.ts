import { summarize } from "../../../src/domain/outcome/index.ts";
import { savedPrompt } from "../../../src/infrastructure/utils/index.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  issue,
  fillSlots,
  isolatedIssues,
} from "../../runner-fixture.ts";
import type { Job, Run } from "../../../src/orchestration/runner/index.ts";
import { join } from "node:path";
import { AttentionError } from "../../../src/domain/jobs/index.ts";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { withConsole } from "../../capture-console.ts";

// The disk drops as each scheduled run starts, so the run's own disk gate sees the drop.
const dropDiskOnRun =
  (drop: () => void) =>
  (run: Run["agents"]["scheduler"]["run"]): Run["agents"]["scheduler"]["run"] =>
  (reservation, action) =>
    run(reservation, async (signal) => {
      drop();
      return action(signal);
    });

test("a failed disk space read preserves the original failure", async () => {
  const original = new Error("original failure");
  const { runner } = fixture(
    {},
    {
      freeSpace: async () => {
        throw new Error("statfs failed");
      },
    },
  );
  await assert.rejects(
    runner.workspace.retry(async () => {
      throw original;
    }),
    (error) => error === original,
  );
});

test("typed stage disk exhaustion retries even when repository space is healthy", async () => {
  let attempts = 0;
  const { runner, state, fakeStage } = fixture(
    { maxFailedStages: 1 },
    { freeSpace: async () => 6_000_000_000 },
  );
  fakeStage.impl = async (_job, _provider, role) => {
    if (role === "implementation" && ++attempts === 1)
      throw Object.assign(new Error("write failed"), { code: "ENOSPC" });
    return {
      sha: "reviewed",
      stdout:
        role === "review"
          ? '<sandcastle-review>{"verdict":"approved","findings":[],"summary":"ok","validation":"ok"}</sandcastle-review>'
          : "done",
      verification: "",
    };
  };
  await isolatedIssues(runner).work(issue(1), "main", "main");
  assert.equal(attempts, 2);
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].attention, undefined);
});

test("landing retries a disk-full close after space returns", async () => {
  let free = 6_000_000_000,
    attempts = 0;
  const { runner, state, tracker, clock } = fixture(
    {
      forge: "none",
      landing: "request",
    },
    { freeSpace: async () => free },
  );
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    status: "approved",
    reviewedSha: "reviewed",
    reviewer: "codex",
    report: { summary: "done", validation: "passed" },
  } as Job;
  tracker.close = async () => {
    if (++attempts === 1) {
      throw Object.assign(new Error("write failed"), { code: "ENOSPC" });
    }
    return undefined;
  };
  clock.wait = async () => {
    free = 6_000_000_000;
  };
  await isolatedIssues(runner).land(issue(1));
  assert.equal(attempts, 2);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[1].attention, undefined);
});

test("shutdown during a disk read prevents the reserved stage from starting", async () => {
  let resolve!: (free: number) => void;
  let started = false;
  const { runner, fakeStage, interrupt } = fixture(
    {},
    {
      freeSpace: () =>
        new Promise((r) => {
          resolve = r;
        }),
    },
  );
  fakeStage.impl = async () => {
    started = true;
    return { sha: "", stdout: "", verification: "" };
  };
  const reservation = runner.agents.scheduler.reserve("codex", "test");
  const stage = runner.agents.stage({
    job: { number: 1 } as Job,
    role: "implementation",
    prompt: savedPrompt(""),
    reservation,
  });
  while (!resolve) await new Promise((r) => setImmediate(r));
  interrupt();
  resolve(6_000_000_000);
  await stage.catch(() => {});
  reservation.release();
  assert.equal(started, false);
});

test("disk exhaustion during a stage waits and retries without charging the issue", async () => {
  let free = 6_000_000_000;
  let attempts = 0;
  const { runner, state, clock, fakeStage } = fixture(
    { maxFailedStages: 1 },
    { freeSpace: async () => free },
  );
  clock.wait = async () => {
    free = 6_000_000_000;
  };
  fakeStage.impl = async (_job, _provider, role) => {
    if (role === "implementation" && ++attempts === 1) {
      free = 0;
      throw new Error("ENOSPC: no space left on device");
    }
    return {
      sha: "reviewed",
      stdout:
        role === "review"
          ? '<sandcastle-review>{"verdict":"approved","findings":[],"summary":"ok","validation":"ok"}</sandcastle-review>'
          : "done",
      verification: "",
    };
  };
  await isolatedIssues(runner).work(issue(1), "main", "main");
  assert.equal(attempts, 2);
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].attention, undefined);
});

test("a disk-full initial state save retries the job after space returns", async () => {
  let free = 6_000_000_000;
  let writes = 0;
  const { runner, state, clock, fakeStage } = fixture(
    {},
    {
      freeSpace: async () => free,
      save: () => {
        if (++writes === 1) {
          free = 0;
          throw Object.assign(new Error("no space left on device"), {
            code: "ENOSPC",
          });
        }
      },
    },
  );
  clock.wait = async () => {
    free = 6_000_000_000;
  };
  fakeStage.impl = async (_job, _provider, role) => ({
    sha: "reviewed",
    stdout:
      role === "review"
        ? '<sandcastle-review>{"verdict":"approved","findings":[],"summary":"ok","validation":"ok"}</sandcastle-review>'
        : "done",
    verification: "",
  });
  await isolatedIssues(runner).work(issue(1), "main", "main");
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].attention, undefined);
  assert.ok(writes > 1);
});

test("disk wait polls quota while another agent is running", async () => {
  let now = 0;
  let free = 0;
  const polls: number[] = [];
  const { runner, clock, quotas } = fixture(
    {},
    {
      clock: {
        now: () => now,
        wait: async (ms) => {
          now += ms;
        },
      },
      freeSpace: async () => free,
    },
  );
  quotas.refresh = async () => {
    polls.push(now);
  };
  const reservation = runner.agents.scheduler.reserve("codex", "test");
  let finish!: () => void;
  let running = false;
  const agent = runner.agents.scheduler.run(reservation, async () => {
    running = true;
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    running = false;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(running);
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    await wait(ms, signal);
    if (now >= 300_000) free = 6_000_000_000;
  };
  await fillSlots(runner, "main", () => {});
  assert.ok(running);
  finish();
  await agent;
  reservation.release();
  assert.ok(polls.includes(120_000));
  assert.ok(polls.includes(240_000));
});

test("disk wait retries deferred backlog cleanup before measuring space", async () => {
  let reads = 0;
  let free = 0;
  const { runner, events, tracker, clock, interrupt } = fixture(
    {},
    {
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args[0] === "for-each-ref") return "refs/heads/toddler/issue-9";
          if (args.join(" ") === "worktree list --porcelain -z")
            return listing("toddler/issue-9");
          if (args[0] === "worktree" && args[1] === "remove")
            free = 6_000_000_000;
          return next(file, args, options);
        },
      freeSpace: async () => free,
    },
  );
  tracker.issues = async () => {
    if (++reads <= 2) throw new Error("offline");
    return [];
  };
  const wait = clock.wait;
  let waits = 0;
  clock.wait = async (ms, signal) => {
    if (++waits > 2) {
      interrupt();
      return;
    }
    await wait(ms, signal);
  };
  await runner.workspace.sweep();
  await fillSlots(runner, "main", () => {});
  assert.equal(reads >= 3, true);
  assert.ok(events.some((e) => e[1] === "worktree" && e[2] === "remove"));
  assert.equal(waits, 1);
});

test("a stage waits for connectivity lost during a disk wait", async () => {
  let free = 6_000_000_000;
  let online = false;
  const { runner, state, tracker, clock, fakeStage } = fixture(
    {},
    {
      // A leftover issue branch makes the disk wait's sweep read the backlog.
      git:
        (next) =>
        async (file, args = [], options) =>
          args[0] === "for-each-ref"
            ? "refs/heads/toddler/issue-9"
            : next(file, args, options),
      freeSpace: async () => free,
      probe: async () => online,
      scheduler: { run: dropDiskOnRun(() => (free = 0)) },
    },
  );
  // The forge goes away while the disk is full: the sweep's backlog read fails and the probe finds no connection.
  tracker.issues = async () => {
    if (free === 0 && !online) throw new Error("offline");
    return [issue(1)];
  };
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    if (ms === 300_000 && free === 0) free = 6_000_000_000;
    else if (ms === 300_000) online = true;
    await wait(ms, signal);
  };
  const impl = fakeStage.impl;
  const startedOffline: boolean[] = [];
  fakeStage.impl = async (...args) => {
    startedOffline.push(runner.outage.isOffline());
    return impl(...args);
  };
  const outcome = await runner.run("main");
  assert.ok(outcome.offlineMs >= 300_000, "the run waited for the connection");
  assert.ok(startedOffline.length > 0);
  assert.ok(startedOffline.every((offline) => !offline));
  assert.equal(state.jobs[1].status, "approved");
});

test("interrupting the final disk wait leaves the unstarted job resumable", async () => {
  let free = 6_000_000_000;
  const { runner, state, events, tracker, clock, interrupt } = fixture(
    {},
    {
      freeSpace: async () => free,
      scheduler: { run: dropDiskOnRun(() => (free = 0)) },
    },
  );
  tracker.issues = async () => [issue(1)];
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    if (ms === 300_000) interrupt();
    await wait(ms, signal);
  };
  await runner.run("main");
  assert.equal(events.filter((e) => e[0] === "stage").length, 0);
  assert.equal(state.jobs[1].status, "implementation");
  assert.equal(state.jobs[1].attention, undefined);
});

test("landing waits again after base lookup before delivery", async () => {
  let free = 6_000_000_000;
  const { runner, state, forge, clock } = fixture(
    {
      forge: "none",
      landing: "request",
    },
    { freeSpace: async () => free },
  );
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    status: "approved",
    reviewedSha: "reviewed",
    reviewer: "codex",
    report: { summary: "done", validation: "passed" },
  } as Job;
  const base = forge.base;
  forge.base = async (...args) => {
    const result = await base(...args);
    free = 0;
    return result;
  };
  let waited = false;
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    if (ms === 300_000) {
      waited = true;
      free = 6_000_000_000;
    }
    await wait(ms, signal);
  };
  const deliver = forge.deliver;
  forge.deliver = async (...args) => {
    assert.ok(waited);
    assert.ok(free >= 5_000_000_000);
    return deliver(...args);
  };
  await isolatedIssues(runner).land(issue(1));
  assert.equal(state.jobs[1].status, "landed");
});

test("landing waits before closing an approved local issue with a current base", async () => {
  let free = 0;
  const { runner, state, tracker, clock } = fixture(
    {
      forge: "none",
      landing: "request",
    },
    { freeSpace: async () => free },
  );
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    status: "approved",
    reviewedSha: "reviewed",
    reviewer: "codex",
    report: { summary: "done", validation: "passed" },
  } as Job;
  const close = tracker.close;
  let closed = false;
  tracker.close = async (...args) => {
    assert.ok(free >= 5_000_000_000);
    closed = true;
    return close(...args);
  };
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    if (ms === 300_000 && !signal?.aborted) free = 6_000_000_000;
    await wait(ms, signal);
  };
  await isolatedIssues(runner).land(issue(1));
  assert.ok(closed);
});

test("a disk drop during the final quota refresh delays the stage", async () => {
  let free = 6_000_000_000;
  const { runner, state, tracker, clock, fakeStage } = fixture(
    { landing: "request" },
    {
      freeSpace: async () => free,
      scheduler: { run: dropDiskOnRun(() => (free = 0)) },
    },
  );
  tracker.issues = async () => [issue(1)];
  const original = fakeStage.impl;
  fakeStage.impl = async (...args) => {
    assert.ok(free >= 5_000_000_000, "stage started with low disk");
    return original(...args);
  };
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    if (ms === 300_000 && !signal?.aborted) free = 6_000_000_000;
    await wait(ms, signal);
  };
  await runner.run("main");
  assert.equal(state.jobs[1].status, "landed");
});

test("disk is checked again between implementation and review", async () => {
  let free = 6_000_000_000;
  const { runner, state, events, tracker, clock, fakeStage } = fixture(
    { landing: "request" },
    { freeSpace: async () => free },
  );
  tracker.issues = async () => [issue(1)];
  const original = fakeStage.impl;
  fakeStage.impl = async (...args) => {
    const result = await original(...args);
    if (args[2] === "implementation") free = 3_000_000_000;
    return result;
  };
  const wait = clock.wait;
  let waited = false;
  clock.wait = async (ms, signal) => {
    if (ms === 300_000 && !signal?.aborted && free < 5_000_000_000) {
      assert.deepEqual(
        events.filter((e) => e[0] === "stage").map((e) => e[2]),
        ["implementation"],
      );
      waited = true;
      free = 6_000_000_000;
    }
    await wait(ms, signal);
  };
  await runner.run("main");
  assert.ok(waited);
  assert.equal(state.jobs[1].status, "landed");
});

test("low disk waits before saving a new job", async () => {
  let free = 0;
  const { runner, state, tracker, clock } = fixture(
    { landing: "request" },
    {
      freeSpace: async () => free,
      save: () =>
        assert.ok(free >= 5_000_000_000, "state saved while disk is full"),
    },
  );
  tracker.issues = async () => [issue(1)];
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    if (ms === 300_000 && !signal?.aborted) {
      assert.equal(state.jobs[1], undefined);
      free = 6_000_000_000;
    }
    await wait(ms, signal);
  };
  await runner.run("main");
  assert.equal(state.jobs[1].status, "landed");
});

test("landing waits for disk before preparing its verification", async () => {
  let free = 0;
  let behind = true;
  const { runner, state, events, forge, clock, fakeStage } = fixture(
    {
      forge: "none",
      landing: "request",
    },
    {
      freeSpace: async () => free,
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args[0] === "merge-base" && behind) {
            behind = false;
            throw Object.assign(new Error("not ancestor"), { code: 1 });
          }
          if (args[0] === "merge") free = 0;
          return next(file, args, options);
        },
    },
  );
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    status: "approved",
    reviewedSha: "reviewed",
    reviewer: "codex",
    report: { summary: "done", validation: "passed" },
  } as Job;
  const wait = clock.wait;
  let waits = 0;
  let verified = false;
  fakeStage.verify = async () => {
    verified = true;
    return { passed: true };
  };
  clock.wait = async (ms, signal) => {
    if (ms === 300_000 && !signal?.aborted) {
      if (!waits)
        assert.ok(!events.some((e) => e[1] === "worktree" && e[2] === "add"));
      assert.equal(verified, false);
      waits++;
      free = 6_000_000_000;
    }
    await wait(ms, signal);
  };
  await isolatedIssues(runner).land(issue(1));
  assert.equal(waits, 2);
  assert.ok(verified);
  assert.ok(events.some((e) => e[1] === "worktree" && e[2] === "add"));
  assert.equal(state.jobs[1].status, "landed");
});

test("low disk sweeps and waits five minutes without starting or parking a stage, then resumes", async () => {
  let free = 3_000_000_000;
  const { runner, events, state, tracker, clock } = fixture(
    { landing: "request" },
    { freeSpace: async () => free },
  );
  tracker.issues = async () => [issue(1)];
  const wait = clock.wait;
  let waits = 0;
  clock.wait = async (ms, signal) => {
    if (ms === 5 * 60_000 && !signal?.aborted) {
      assert.equal(events.filter((e) => e[0] === "stage").length, 0);
      assert.equal(state.jobs[1]?.attention, undefined);
      if (++waits === 2) free = 6_000_000_000;
    }
    await wait(ms, signal);
  };
  const { lines: log } = await withConsole("log", () => runner.run("main"));
  assert.equal(waits, 2);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(events.filter((e) => e[0] === "stage").length, 2);
  assert.ok(log.some((line) => line.includes("waiting: low disk (3 GB free)")));
  assert.ok(
    events.filter((e) => e.slice(1).join(" ") === "worktree prune").length >= 2,
  );
});

test("disk recovery does not retry an ENOSPC message when disk is healthy", async () => {
  const { runner } = fixture({}, { freeSpace: async () => 6_000_000_000 });
  let attempts = 0;
  await assert.rejects(
    runner.workspace.retry(async () => {
      attempts++;
      throw new Error("expected ENOSPC");
    }),
    /expected ENOSPC/,
  );
  assert.equal(attempts, 1);
});

test("a typed disk-full error waits before retrying even when repository disk is healthy", async () => {
  const { runner, clock } = fixture(
    {},
    { freeSpace: async () => 6_000_000_000 },
  );
  let waits = 0;
  clock.wait = async () => {
    waits++;
  };
  let attempts = 0;
  await runner.workspace.retry(async () => {
    if (++attempts === 1)
      throw Object.assign(new Error("full"), { code: "ENOSPC" });
  });
  assert.equal(waits, 1);
});

test("the disk floor comes from the option: below it a stage waits with disk low, above it the stage starts", async () => {
  let free = 12_000_000_000;
  const { runner, events, state, tracker, clock } = fixture(
    { landing: "request" },
    { diskFloor: 20_000_000_000, freeSpace: async () => free },
  );
  tracker.issues = async () => [issue(1)];
  const wait = clock.wait;
  let sawLow = false;
  clock.wait = async (ms, signal) => {
    if (ms === 5 * 60_000 && !signal?.aborted) {
      assert.equal(events.filter((e) => e[0] === "stage").length, 0);
      sawLow = runner.workspace.report().diskLow;
      free = 25_000_000_000;
    }
    await wait(ms, signal);
  };
  const outcome = await runner.run("main");
  assert.ok(sawLow);
  assert.equal(runner.workspace.report().diskLow, false);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(outcome.diskLow, undefined);
});

test("the night cleanup runs before the disk gate decides, and its report survives later passes", async () => {
  let free = 12_000_000_000;
  let passes = 0;
  const { runner, state, tracker, clock, fakeStage } = fixture(
    { landing: "request" },
    {
      cleanLeftovers: true,
      diskFloor: 20_000_000_000,
      freeSpace: async () => free,
      cleanOld: async () => {
        passes++;
        free = 25_000_000_000;
        return passes > 1
          ? { removed: [], needsDecision: [] }
          : {
              removed: [{ kind: "preserved-worktree", path: "/old" }],
              needsDecision: [],
            };
      },
    },
  );
  tracker.issues = async () => [issue(1)];
  // The disk fills again while the stage runs, so the gate before landing runs the cleanup a second time.
  const impl = fakeStage.impl;
  fakeStage.impl = async (...args) => {
    free = 12_000_000_000;
    return impl(...args);
  };
  let waited = false;
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    if (ms === 5 * 60_000) waited = true;
    await wait(ms, signal);
  };
  await runner.run("main");
  assert.equal(waited, false);
  assert.equal(state.jobs[1].status, "landed");
  assert.ok(passes >= 2, "a later pass ran");
  assert.deepEqual(
    runner.workspace.report().leftovers?.removed.map((l) => l.path),
    ["/old"],
  );
});

test("a run that ends while disk is low says so in its summary", async () => {
  const { runner, tracker, clock, interrupt } = fixture(
    { landing: "request" },
    { freeSpace: async () => 1_000_000_000 },
  );
  tracker.issues = async () => [issue(1)];
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    if (ms === 5 * 60_000) interrupt();
    await wait(ms, signal);
  };
  const outcome = await runner.run("main");
  assert.equal(outcome.diskLow, true);
  assert.ok(summarize(outcome).lines.some((l) => l.startsWith("Disk low")));
});

const worktree = (branch: string) =>
  join(
    fixture().runner.project.root,
    ".sandcastle/worktrees",
    branch.replaceAll("/", "-"),
  );
const listing = (branch: string) =>
  `worktree /repo\0branch refs/heads/main\0\0worktree ${worktree(branch)}\0branch refs/heads/${branch}\0\0`;
