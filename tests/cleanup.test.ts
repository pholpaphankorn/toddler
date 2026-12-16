import { summarize } from "../src/outcome.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, realStage, stub } from "./runner-fixture.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AttentionError } from "../src/jobs.ts";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { execFileSync } from "node:child_process";

test("a failed disk space read preserves the original failure", async () => {
  const { runner } = fixture();
  const original = new Error("original failure");
  runner.freeSpace = async () => {
    throw new Error("statfs failed");
  };
  await assert.rejects(
    runner.retryDisk(async () => {
      throw original;
    }),
    (error) => error === original,
  );
});

test("typed stage disk exhaustion retries even when repository space is healthy", async () => {
  const { runner, state } = fixture({ maxFailedStages: 1 });
  let attempts = 0;
  runner.freeSpace = async () => 6_000_000_000;
  stub(runner).impl = async (_job, _provider, role) => {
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
  await runner.work(issue(1), "main", "main");
  assert.equal(attempts, 2);
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].attention, undefined);
});

test("landing retries a disk-full close after space returns", async () => {
  const { runner, state } = fixture({ forge: "none", landing: "request" });
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    status: "approved",
    reviewedSha: "reviewed",
    reviewer: "codex",
    report: { summary: "done", validation: "passed" },
  } as never;
  let free = 6_000_000_000,
    attempts = 0;
  runner.freeSpace = async () => free;
  runner.tracker.close = async () => {
    if (++attempts === 1) {
      throw Object.assign(new Error("write failed"), { code: "ENOSPC" });
    }
    return undefined;
  };
  runner.clock.wait = async () => {
    free = 6_000_000_000;
  };
  await runner.land(issue(1));
  assert.equal(attempts, 2);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[1].attention, undefined);
});

test("shutdown during a disk read prevents the reserved stage from starting", async () => {
  const { runner } = fixture();
  let resolve!: (free: number) => void;
  let started = false;
  runner.freeSpace = () =>
    new Promise((r) => {
      resolve = r;
    });
  stub(runner).impl = async () => {
    started = true;
    return { sha: "", stdout: "", verification: "" };
  };
  const reservation = runner.scheduler.reserve("codex", "test");
  const stage = runner.stage(
    { number: 1 } as never,
    "codex",
    "implementation",
    "",
    reservation,
  );
  while (!resolve) await new Promise((r) => setImmediate(r));
  runner.interrupted = true;
  resolve(6_000_000_000);
  await stage.catch(() => {});
  reservation.release();
  assert.equal(started, false);
});

test("disk exhaustion during a stage waits and retries without charging the issue", async () => {
  const { runner, state } = fixture({ maxFailedStages: 1 });
  let free = 6_000_000_000;
  let attempts = 0;
  runner.freeSpace = async () => free;
  runner.clock.wait = async () => {
    free = 6_000_000_000;
  };
  stub(runner).impl = async (_job, _provider, role) => {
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
  await runner.work(issue(1), "main", "main");
  assert.equal(attempts, 2);
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].attention, undefined);
});

test("a disk-full initial state save retries the job after space returns", async () => {
  const { runner, state } = fixture();
  let free = 6_000_000_000;
  let writes = 0;
  runner.freeSpace = async () => free;
  runner.store.save = () => {
    if (++writes === 1) {
      free = 0;
      throw Object.assign(new Error("no space left on device"), {
        code: "ENOSPC",
      });
    }
  };
  runner.clock.wait = async () => {
    free = 6_000_000_000;
  };
  stub(runner).impl = async (_job, _provider, role) => ({
    sha: "reviewed",
    stdout:
      role === "review"
        ? '<sandcastle-review>{"verdict":"approved","findings":[],"summary":"ok","validation":"ok"}</sandcastle-review>'
        : "done",
    verification: "",
  });
  await runner.work(issue(1), "main", "main");
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].attention, undefined);
  assert.ok(writes > 1);
});

test("disk wait polls quota while another agent is running", async () => {
  const { runner } = fixture();
  let now = 0;
  let free = 0;
  const polls: number[] = [];
  runner.scheduler.clock = {
    now: () => now,
    wait: async (ms) => {
      now += ms;
    },
  };
  runner.freeSpace = async () => free;
  runner.scheduler.quotas.refresh = async () => {
    polls.push(now);
    return [];
  };
  const reservation = runner.scheduler.reserve("codex", "test");
  let finish!: () => void;
  let running = false;
  const agent = runner.scheduler.run(reservation, async () => {
    running = true;
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    running = false;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(running);
  const wait = runner.clock.wait;
  runner.clock.wait = async (ms, signal) => {
    await wait(ms, signal);
    if (now >= 300_000) free = 6_000_000_000;
  };
  await runner.fill("main", () => {});
  assert.ok(running);
  finish();
  await agent;
  reservation.release();
  assert.ok(polls.includes(120_000));
  assert.ok(polls.includes(240_000));
});

test("disk wait retries deferred backlog cleanup before measuring space", async () => {
  const { runner, events } = fixture();
  let reads = 0;
  let free = 0;
  runner.tracker.issues = async () => {
    if (++reads <= 2) throw new Error("offline");
    return [];
  };
  const git = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    if (args[0] === "for-each-ref") return "refs/heads/toddler/issue-9";
    if (args.join(" ") === "worktree list --porcelain -z")
      return listing("toddler/issue-9");
    if (args[0] === "worktree" && args[1] === "remove") free = 6_000_000_000;
    return git(file, args, options);
  };
  runner.freeSpace = async () => free;
  const wait = runner.clock.wait;
  let waits = 0;
  runner.clock.wait = async (ms, signal) => {
    if (++waits > 2) {
      runner.interrupted = true;
      return;
    }
    await wait(ms, signal);
  };
  await runner.sweep();
  await runner.fill("main", () => {});
  assert.equal(reads >= 3, true);
  assert.ok(events.some((e) => e[1] === "worktree" && e[2] === "remove"));
  assert.equal(waits, 1);
});

test("a stage waits for connectivity lost during a disk wait", async () => {
  const { runner, state } = fixture();
  runner.tracker.issues = async () => [issue(1)];
  let free = 6_000_000_000;
  let online = false;
  const run = runner.scheduler.run.bind(runner.scheduler);
  runner.scheduler.run = async (reservation, action) =>
    run(reservation, async (signal) => {
      free = 0;
      return action(signal);
    });
  runner.freeSpace = async () => free;
  runner.probe = async () => online;
  const wait = runner.clock.wait;
  runner.clock.wait = async (ms, signal) => {
    if (ms === 300_000 && free === 0) {
      runner.offlineSince = runner.clock.now();
      free = 6_000_000_000;
    } else if (ms === 300_000) online = true;
    await wait(ms, signal);
  };
  const impl = stub(runner).impl;
  stub(runner).impl = async (...args) => {
    assert.equal(runner.offlineSince, undefined);
    return impl(...args);
  };
  await runner.run("main");
  assert.equal(state.jobs[1].status, "approved");
});

test("interrupting the final disk wait leaves the unstarted job resumable", async () => {
  const { runner, state, events } = fixture();
  runner.tracker.issues = async () => [issue(1)];
  let free = 6_000_000_000;
  runner.freeSpace = async () => free;
  const run = runner.scheduler.run.bind(runner.scheduler);
  runner.scheduler.run = async (reservation, action) =>
    run(reservation, async (signal) => {
      free = 0;
      return action(signal);
    });
  const wait = runner.clock.wait;
  runner.clock.wait = async (ms, signal) => {
    if (ms === 300_000) runner.interrupted = true;
    await wait(ms, signal);
  };
  await runner.run("main");
  assert.equal(events.filter((e) => e[0] === "stage").length, 0);
  assert.equal(state.jobs[1].status, "implementation");
  assert.equal(state.jobs[1].attention, undefined);
});

test("landing waits again after base lookup before delivery", async () => {
  const { runner, state } = fixture({ forge: "none", landing: "request" });
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    status: "approved",
    reviewedSha: "reviewed",
    reviewer: "codex",
    report: { summary: "done", validation: "passed" },
  } as never;
  let free = 6_000_000_000;
  runner.freeSpace = async () => free;
  const base = runner.forge.base;
  runner.forge.base = async (...args) => {
    const result = await base(...args);
    free = 0;
    return result;
  };
  let waited = false;
  const wait = runner.clock.wait;
  runner.clock.wait = async (ms, signal) => {
    if (ms === 300_000) {
      waited = true;
      free = 6_000_000_000;
    }
    await wait(ms, signal);
  };
  const deliver = runner.forge.deliver;
  runner.forge.deliver = async (...args) => {
    assert.ok(waited);
    assert.ok(free >= 5_000_000_000);
    return deliver(...args);
  };
  await runner.land(issue(1));
  assert.equal(state.jobs[1].status, "landed");
});

test("landing waits before closing an approved local issue with a current base", async () => {
  const { runner, state } = fixture({ forge: "none", landing: "request" });
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    status: "approved",
    reviewedSha: "reviewed",
    reviewer: "codex",
    report: { summary: "done", validation: "passed" },
  } as never;
  let free = 0;
  runner.freeSpace = async () => free;
  const close = runner.tracker.close;
  let closed = false;
  runner.tracker.close = async (...args) => {
    assert.ok(free >= 5_000_000_000);
    closed = true;
    return close(...args);
  };
  const wait = runner.clock.wait;
  runner.clock.wait = async (ms, signal) => {
    if (ms === 300_000 && !signal?.aborted) free = 6_000_000_000;
    await wait(ms, signal);
  };
  await runner.land(issue(1));
  assert.ok(closed);
});

test("a disk drop during the final quota refresh delays the stage", async () => {
  const { runner, state } = fixture({ landing: "request" });
  runner.tracker.issues = async () => [issue(1)];
  let free = 6_000_000_000;
  runner.freeSpace = async () => free;
  const run = runner.scheduler.run.bind(runner.scheduler);
  runner.scheduler.run = async (reservation, action) =>
    run(reservation, async (signal) => {
      free = 0;
      return action(signal);
    });
  const original = stub(runner).impl;
  stub(runner).impl = async (...args) => {
    assert.ok(free >= 5_000_000_000, "stage started with low disk");
    return original(...args);
  };
  const wait = runner.clock.wait;
  runner.clock.wait = async (ms, signal) => {
    if (ms === 300_000 && !signal?.aborted) free = 6_000_000_000;
    await wait(ms, signal);
  };
  await runner.run("main");
  assert.equal(state.jobs[1].status, "landed");
});

test("disk is checked again between implementation and review", async () => {
  const { runner, state, events } = fixture({ landing: "request" });
  runner.tracker.issues = async () => [issue(1)];
  let free = 6_000_000_000;
  runner.freeSpace = async () => free;
  const original = stub(runner).impl;
  stub(runner).impl = async (...args) => {
    const result = await original(...args);
    if (args[2] === "implementation") free = 3_000_000_000;
    return result;
  };
  const wait = runner.clock.wait;
  let waited = false;
  runner.clock.wait = async (ms, signal) => {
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
  const { runner, state } = fixture({ landing: "request" });
  runner.tracker.issues = async () => [issue(1)];
  let free = 0;
  runner.freeSpace = async () => free;
  const save = runner.store.save;
  runner.store.save = () => {
    assert.ok(free >= 5_000_000_000, "state saved while disk is full");
    save();
  };
  const wait = runner.clock.wait;
  runner.clock.wait = async (ms, signal) => {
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
  const { runner, state, events } = fixture({
    forge: "none",
    landing: "request",
  });
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    status: "approved",
    reviewedSha: "reviewed",
    reviewer: "codex",
    report: { summary: "done", validation: "passed" },
  } as never;
  let free = 0;
  runner.freeSpace = async () => free;
  const git = runner.gitCommand;
  let behind = true;
  runner.gitCommand = async (file, args = [], options) => {
    if (args[0] === "merge-base" && behind) {
      behind = false;
      throw Object.assign(new Error("not ancestor"), { code: 1 });
    }
    if (args[0] === "merge") free = 0;
    return git(file, args, options);
  };
  const wait = runner.clock.wait;
  let waits = 0;
  let verified = false;
  stub(runner).verify = async () => {
    verified = true;
    return { passed: true };
  };
  runner.clock.wait = async (ms, signal) => {
    if (ms === 300_000 && !signal?.aborted) {
      if (!waits)
        assert.ok(!events.some((e) => e[1] === "worktree" && e[2] === "add"));
      assert.equal(verified, false);
      waits++;
      free = 6_000_000_000;
    }
    await wait(ms, signal);
  };
  await runner.land(issue(1));
  assert.equal(waits, 2);
  assert.ok(verified);
  assert.ok(events.some((e) => e[1] === "worktree" && e[2] === "add"));
  assert.equal(state.jobs[1].status, "landed");
});

test("low disk sweeps and waits five minutes without starting or parking a stage, then resumes", async () => {
  const { runner, events, state } = fixture({ landing: "request" });
  runner.tracker.issues = async () => [issue(1)];
  let free = 3_000_000_000;
  runner.freeSpace = async () => free;
  const wait = runner.clock.wait;
  let waits = 0;
  runner.clock.wait = async (ms, signal) => {
    if (ms === 5 * 60_000 && !signal?.aborted) {
      assert.equal(events.filter((e) => e[0] === "stage").length, 0);
      assert.equal(state.jobs[1]?.attention, undefined);
      if (++waits === 2) free = 6_000_000_000;
    }
    await wait(ms, signal);
  };
  const log: string[] = [];
  const original = console.log;
  console.log = (...args) => void log.push(args.join(" "));
  try {
    await runner.run("main");
  } finally {
    console.log = original;
  }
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
  const { runner } = fixture();
  runner.freeSpace = async () => 6_000_000_000;
  let attempts = 0;
  await assert.rejects(
    runner.retryDisk(async () => {
      attempts++;
      throw new Error("expected ENOSPC");
    }),
    /expected ENOSPC/,
  );
  assert.equal(attempts, 1);
});

test("a typed disk-full error waits before retrying even when repository disk is healthy", async () => {
  const { runner } = fixture();
  runner.freeSpace = async () => 6_000_000_000;
  let waits = 0;
  runner.clock.wait = async () => {
    waits++;
  };
  let attempts = 0;
  await runner.retryDisk(async () => {
    if (++attempts === 1)
      throw Object.assign(new Error("full"), { code: "ENOSPC" });
  });
  assert.equal(waits, 1);
});

test("the disk floor comes from the option: below it a stage waits with disk low, above it the stage starts", async () => {
  const { runner, events, state } = fixture({ landing: "request" });
  runner.diskFloor = 20_000_000_000;
  runner.tracker.issues = async () => [issue(1)];
  let free = 12_000_000_000;
  runner.freeSpace = async () => free;
  const wait = runner.clock.wait;
  let sawLow = false;
  runner.clock.wait = async (ms, signal) => {
    if (ms === 5 * 60_000 && !signal?.aborted) {
      assert.equal(events.filter((e) => e[0] === "stage").length, 0);
      sawLow = runner.diskLow;
      free = 25_000_000_000;
    }
    await wait(ms, signal);
  };
  const outcome = await runner.run("main");
  assert.ok(sawLow);
  assert.equal(runner.diskLow, false);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(outcome.diskLow, undefined);
});

test("the night cleanup runs before the disk gate decides, and its report survives later passes", async () => {
  const { runner, state } = fixture({ landing: "request" });
  (runner as unknown as { sweepLeftovers: boolean }).sweepLeftovers = true;
  runner.diskFloor = 20_000_000_000;
  runner.tracker.issues = async () => [issue(1)];
  let free = 12_000_000_000;
  runner.freeSpace = async () => free;
  let passes = 0;
  runner.cleanOld = async () => {
    passes++;
    if (passes > 1) return { removed: [], needsDecision: [] };
    free = 25_000_000_000;
    return {
      removed: [{ kind: "preserved-worktree", path: "/old" }],
      needsDecision: [],
    };
  };
  let waited = false;
  const wait = runner.clock.wait;
  runner.clock.wait = async (ms, signal) => {
    if (ms === 5 * 60_000) waited = true;
    await wait(ms, signal);
  };
  await runner.run("main");
  assert.equal(waited, false);
  assert.equal(state.jobs[1].status, "landed");
  await (
    runner as unknown as { removeLeftovers(): Promise<void> }
  ).removeLeftovers();
  assert.deepEqual(
    runner.leftovers?.removed.map((l) => l.path),
    ["/old"],
  );
});

test("a run that ends while disk is low says so in its summary", async () => {
  const { runner } = fixture({ landing: "request" });
  runner.tracker.issues = async () => [issue(1)];
  runner.freeSpace = async () => 1_000_000_000;
  const wait = runner.clock.wait;
  runner.clock.wait = async (ms, signal) => {
    if (ms === 5 * 60_000) runner.interrupted = true;
    await wait(ms, signal);
  };
  const outcome = await runner.run("main");
  assert.equal(outcome.diskLow, true);
  assert.ok(summarize(outcome).lines.some((l) => l.startsWith("Disk low")));
});

const worktree = (branch: string) =>
  join(
    fixture().runner.root,
    ".sandcastle/worktrees",
    branch.replaceAll("/", "-"),
  );
const listing = (branch: string) =>
  `worktree /repo\0branch refs/heads/main\0\0worktree ${worktree(branch)}\0branch refs/heads/${branch}\0\0`;
