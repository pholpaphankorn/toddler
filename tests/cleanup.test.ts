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
  const { runner, state } = fixture({ forge: "none", autoMerge: true });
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

test("sweep removes both moved and detached verify worktrees", async () => {
  const root = mkdtempSync(join(process.cwd(), ".cleanup-test-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--allow-empty",
      "-qm",
      "initial",
    );
    const managed = join(root, ".sandcastle", "worktrees");
    mkdirSync(managed, { recursive: true });
    const branch = "toddler/verify-9-abc";
    const moved = join(managed, "moved");
    const detached = join(managed, "toddler-verify-9-abc");
    git("branch", branch);
    git("worktree", "add", "-q", moved, branch);
    git("worktree", "add", "-q", "--detach", detached, "HEAD");
    const { runner } = fixture({}, root);
    runner.gitCommand = async (_file, args = []) => git(...args);
    await runner.sweep();
    assert.equal(existsSync(moved), false);
    assert.equal(existsSync(detached), false);
    assert.equal(git("branch", "--list", branch), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("sweep rejects a symlink alias to an outside worktree", async () => {
  const root = mkdtempSync(join(process.cwd(), ".cleanup-test-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--allow-empty",
      "-qm",
      "initial",
    );
    const managed = join(root, ".sandcastle", "worktrees");
    mkdirSync(managed, { recursive: true });
    const outside = join(root, "outside");
    git("worktree", "add", "-q", "--detach", outside, "HEAD");
    symlinkSync(outside, join(managed, "toddler-verify-9-abc"));
    const { runner } = fixture({}, root);
    runner.gitCommand = async (_file, args = []) =>
      args.join(" ") === "worktree list --porcelain -z"
        ? `worktree ${join(managed, "toddler-verify-9-abc")}\0detached\0\0`
        : git(...args);
    await runner.sweep();
    assert.equal(existsSync(outside), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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

test("concurrent sweeps share a backlog read after local verify cleanup", async () => {
  const { runner, events } = fixture();
  let finish!: (issues: ReturnType<typeof issue>[]) => void;
  let reads = 0;
  runner.tracker.issues = () => {
    reads++;
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  const git = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    if (args[0] === "for-each-ref")
      return "refs/heads/toddler/verify-9-abc\nrefs/heads/toddler/issue-8";
    return git(file, args, options);
  };
  const first = runner.sweep();
  const second = runner.sweep();
  while (!finish) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 1);
  assert.ok(
    events.some((e) => e.join(" ") === "git branch -D toddler/verify-9-abc"),
  );
  finish([]);
  await Promise.all([first, second]);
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

test("startup removes a moved managed verify worktree even with a same-named tag", async () => {
  const root = mkdtempSync(join(process.cwd(), ".cleanup-test-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--allow-empty",
      "-qm",
      "initial",
    );
    const branch = "toddler/verify-9-abc";
    const managed = join(root, ".sandcastle", "worktrees");
    mkdirSync(managed, { recursive: true });
    git("branch", branch);
    const moved = join(managed, "moved-verify");
    git("worktree", "add", "-q", moved, branch);
    git("tag", branch);
    const { runner } = fixture({}, root);
    runner.gitCommand = async (_file, args = []) => git(...args);
    await runner.sweep();
    assert.equal(existsSync(moved), false);
    assert.equal(git("branch", "--list", branch), "");
    assert.equal(git("tag", "--list", branch), branch);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a verify path containing a newline cannot remove a resumable worktree", async () => {
  const root = mkdtempSync(join(process.cwd(), ".cleanup-test-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--allow-empty",
      "-qm",
      "initial",
    );
    const managed = join(root, ".sandcastle", "worktrees");
    mkdirSync(managed, { recursive: true });
    const keep = join(managed, "toddler-issue-1");
    const verify = keep + "\nextra";
    git("branch", "toddler/issue-1");
    git("branch", "toddler/verify-2-abc");
    git("worktree", "add", "-q", keep, "toddler/issue-1");
    git("worktree", "add", "-q", verify, "toddler/verify-2-abc");
    const { runner } = fixture({}, root);
    runner.tracker.issues = async () => [issue(1)];
    runner.gitCommand = async (_file, args = []) => git(...args);
    await runner.sweep();
    assert.equal(existsSync(keep), true);
    assert.equal(existsSync(verify), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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

test("startup preserves a verify worktree belonging to another checkout", async () => {
  const { runner, events } = fixture();
  const foreign =
    "/another-checkout/.sandcastle/worktrees/toddler-verify-9-abc";
  const git = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    if (args[0] === "for-each-ref") return "refs/heads/toddler/verify-9-abc";
    if (args.join(" ") === "worktree list --porcelain -z")
      return `worktree ${foreign}\0branch refs/heads/toddler/verify-9-abc\0\0`;
    return git(file, args, options);
  };
  await runner.sweep();
  assert.ok(!events.some((e) => e.includes(foreign)));
  assert.ok(
    !events.some((e) => e.join(" ") === "git branch -D toddler/verify-9-abc"),
  );
});

test("a failed startup backlog read is retried before scheduling exits", async () => {
  const { runner, events } = fixture();
  let reads = 0;
  runner.tracker.issues = async () => {
    if (++reads === 1) throw new Error("temporary failure");
    return [];
  };
  const git = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    if (args[0] === "for-each-ref") return "refs/heads/toddler/issue-9";
    if (args.join(" ") === "worktree list --porcelain -z")
      return listing("toddler/issue-9");
    return git(file, args, options);
  };
  await runner.run("main");
  assert.ok(
    events.some((e) => e.join(" ") === "git branch -D toddler/issue-9"),
  );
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
  const { runner, state } = fixture({ forge: "none", autoMerge: true });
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

test("startup keeps a resumable branch checked out in a stale issue directory", async () => {
  const { runner, events, state } = fixture();
  state.jobs[1] = { number: 1, status: "landed" } as never;
  state.jobs[2] = { number: 2, status: "review" } as never;
  runner.tracker.issues = async () => [issue(2)];
  const base = runner.gitCommand;
  const path = worktree("toddler/issue-1");
  runner.gitCommand = async (file, args = [], options) => {
    if (args[0] === "for-each-ref")
      return "refs/heads/toddler/issue-1\nrefs/heads/toddler/issue-2";
    if (args.join(" ") === "worktree list --porcelain -z")
      return `worktree ${path}\0branch refs/heads/toddler/issue-2\0\0`;
    return base(file, args, options);
  };
  await runner.sweep();
  assert.ok(
    !events.some(
      (e) => e.slice(1).join(" ") === `worktree remove --force ${path}`,
    ),
  );
});

test("landing waits before closing an approved local issue with a current base", async () => {
  const { runner, state } = fixture({ forge: "none", autoMerge: true });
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
  const { runner, state } = fixture({ autoMerge: true });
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
  const { runner, state, events } = fixture({ autoMerge: true });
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
  const { runner, state } = fixture({ autoMerge: true });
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
  const { runner, state, events } = fixture({ forge: "none", autoMerge: true });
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

test("startup removes detached managed verify worktrees and landed branches offline, leaving temporary worktrees alone", async () => {
  const { runner, events, state } = fixture();
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    status: "landed",
    cleaned: true,
  } as never;
  runner.tracker.issues = async () => {
    throw new Error("offline");
  };
  const base = runner.gitCommand;
  const detached = worktree("toddler/verify-2-abc");
  const temporary = join(tmpdir(), "elsewhere");
  runner.gitCommand = async (file, args = [], options) => {
    if (args[0] === "for-each-ref")
      return "refs/heads/toddler/issue-1\nrefs/heads/toddler/issue-3";
    if (args.join(" ") === "worktree list --porcelain -z")
      return `worktree ${detached}\0HEAD abc\0detached\0\0worktree ${temporary}\0branch refs/heads/toddler/issue-1\0\0`;
    return base(file, args, options);
  };
  await runner.sweep();
  const calls = events.map((e) => e.slice(1).join(" "));
  assert.ok(calls.includes(`worktree remove --force ${detached}`));
  assert.ok(!calls.includes("branch -D toddler/issue-1"));
  assert.ok(!calls.includes(`worktree remove --force ${temporary}`));
  assert.ok(!calls.includes("branch -D toddler/issue-3"));
});

test("startup sweeps stale issue and verify branches but keeps resumable and attention work", async () => {
  const { runner, events, state } = fixture();
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    status: "landed",
  } as never;
  state.jobs[2] = {
    number: 2,
    branch: "toddler/issue-2",
    status: "review",
  } as never;
  state.jobs[3] = {
    number: 3,
    branch: "toddler/issue-3",
    status: "review",
    attention: { at: new Date().toISOString() },
  } as never;
  runner.tracker.issues = async () => [issue(2), issue(3)];
  const base = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    if (args[0] === "for-each-ref")
      return [1, 2, 3, 4]
        .map((n) => `refs/heads/toddler/issue-${n}`)
        .concat("refs/heads/toddler/verify-2-abc")
        .join("\n");
    if (args.join(" ") === "worktree list --porcelain -z")
      return (
        [1, 2, 3, 4].map((n) => listing(`toddler/issue-${n}`)).join("") +
        listing("toddler/verify-2-abc")
      );
    return base(file, args, options);
  };
  runner.interrupted = true;
  await runner.run("main");
  const calls = events.map((e) => e.slice(1).join(" "));
  for (const branch of [
    "toddler/issue-1",
    "toddler/issue-4",
    "toddler/verify-2-abc",
  ]) {
    assert.ok(calls.includes(`worktree remove --force ${worktree(branch)}`));
    assert.ok(calls.includes(`branch -D ${branch}`));
  }
  assert.ok(!calls.includes("branch -D toddler/issue-2"));
  assert.ok(!calls.includes("branch -D toddler/issue-3"));
  assert.ok(calls.includes("worktree prune"));
});

const worktree = (branch: string) =>
  join(
    fixture().runner.root,
    ".sandcastle/worktrees",
    branch.replaceAll("/", "-"),
  );
const listing = (branch: string) =>
  `worktree /repo\0branch refs/heads/main\0\0worktree ${worktree(branch)}\0branch refs/heads/${branch}\0\0`;

test("low disk sweeps and waits five minutes without starting or parking a stage, then resumes", async () => {
  const { runner, events, state } = fixture({ autoMerge: true });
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

test("a landed issue's worktrees, branches, tracking ref and remote branch are deleted; a failing delete is only logged", async () => {
  const { runner, events, state } = fixture({
    autoMerge: true,
    forge: "github",
  });
  const base = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    const text = args.join(" ");
    if (text === "worktree list --porcelain -z")
      return listing("toddler/issue-1");
    if (args[0] === "for-each-ref")
      return "refs/heads/toddler/issue-1\nrefs/heads/toddler/verify-1-abc\nrefs/heads/toddler/verify-2-abc";
    if (text === "branch -D toddler/issue-1") throw new Error("busy");
    if (text.startsWith("push origin --delete")) {
      events.push(["git", ...args]);
      throw new Error("error: unable to delete 'x': remote ref does not exist");
    }
    return base(file, args, options);
  };
  runner.tracker.issues = async () => [issue(1)];
  await runner.run("main");
  const git = events
    .filter((e) => e[0] === "git")
    .map((e) => e.slice(1).join(" "));
  assert.equal(state.jobs[1].status, "landed");
  assert.ok(
    git.includes(`worktree remove --force ${worktree("toddler/issue-1")}`),
  );
  assert.ok(git.includes("branch -D toddler/verify-1-abc"));
  assert.ok(git.includes("branch -D toddler/verify-2-abc"));
  assert.ok(git.includes("update-ref -d refs/remotes/origin/toddler/issue-1"));
  assert.ok(git.includes("push origin --delete toddler/issue-1"));
});

test("a landed job holds no verify output", async () => {
  const { runner, state } = fixture({ autoMerge: true, forge: "github" });
  stub(runner).impl = async (_job, _p, role) => ({
    sha: "reviewed",
    stdout:
      role === "review"
        ? `<sandcastle-review>${JSON.stringify({ verdict: "approved", findings: [], summary: "s", validation: "v" })}</sandcastle-review>`
        : "done",
    verification: "verify output",
  });
  runner.tracker.issues = async () => [issue(1)];
  await runner.run("main");
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[1].verification, undefined);
});

test("an issue needing attention keeps its worktree and branches but loses ignored files", async () => {
  const { runner, events, state } = fixture();
  const base = runner.gitCommand;
  const cleaned: (string | undefined)[] = [];
  runner.gitCommand = async (file, args = [], options) => {
    if (args.join(" ") === "worktree list --porcelain -z")
      return listing("toddler/issue-1");
    if (args.join(" ") === "clean -fdX") {
      cleaned.push(options?.cwd);
      return "";
    }
    return base(file, args, options);
  };
  stub(runner).impl = async () => {
    throw new AttentionError("refused", "nope");
  };
  runner.tracker.issues = async () => [issue(1)];
  await runner.run("main");
  assert.ok(state.jobs[1].attention);
  assert.deepEqual(cleaned, [worktree("toddler/issue-1")]);
  assert.ok(
    !events.some((e) => e[1] === "worktree" && e[2] === "remove") &&
      !events.some((e) => e[1] === "branch" && e[2] === "-D"),
  );
});

test("verify removes its worktree and branch, clean or dirty, and a failing delete is logged", async () => {
  const { runner } = fixture();
  const calls: string[] = [];
  runner.gitCommand = async (_file, args = []) => {
    calls.push(args.join(" "));
    if (args[0] === "worktree") throw new Error("gone already");
    return "";
  };
  const stage = realStage(runner, {
    createSandbox: async ({ branch }: { branch: string }) => ({
      worktreePath: `/fixture/${branch}`,
      close: async () => ({ preservedWorktreePath: "/kept" }),
      exec: async () => ({ exitCode: 1, stdout: "", stderr: "bad" }),
    }),
  });
  const result = await stage.verify({ number: 3 }, "abcdef0123456789");
  assert.equal(result.passed, false);
  assert.ok(calls.includes("worktree remove --force /kept"));
  assert.ok(calls.includes("branch -D toddler/verify-3-abcdef012345"));
});

test("a hand-merged request landed by recheck is cleaned in the same pass", async () => {
  const { runner, events, state } = fixture({
    autoMerge: false,
    forge: "github",
  });
  const base = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    if (args.join(" ") === "worktree list --porcelain -z")
      return listing("toddler/issue-1");
    return base(file, args, options);
  };
  state.jobs[1] = {
    number: 1,
    status: "approved",
    pr: "https://github.com/example/repo/pull/1",
    branch: "toddler/issue-1",
    baseBranch: "main",
    reviewedSha: "reviewed",
    verification: "verify output",
  } as never;
  runner.forge.poll = async () => ({ state: "landed" });
  runner.tracker.issues = async () => [];
  await runner.run("main");
  const git = events
    .filter((e) => e[0] === "git")
    .map((e) => e.slice(1).join(" "));
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[1].verification, undefined);
  assert.ok(
    git.includes(`worktree remove --force ${worktree("toddler/issue-1")}`),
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
  const { runner, events, state } = fixture({ autoMerge: true });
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
  const { runner, state } = fixture({ autoMerge: true });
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
  const { runner } = fixture({ autoMerge: true });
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
