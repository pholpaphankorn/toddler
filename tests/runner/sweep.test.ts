import { summarize } from "../../src/outcome.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, realStage, stub } from "../runner-fixture.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AttentionError } from "../../src/jobs.ts";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { execFileSync } from "node:child_process";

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

// Spec 12: after a kill -9 and a rerun, no toddler worktrees or toddler/* branches are left. A run killed during a
// read-only scoring or planning call leaves that call's scratch sandbox behind.
test("sweep removes a scratch sandbox an earlier run left and keeps this run's own", async () => {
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
    const { runner } = fixture({}, root);
    const dead = `toddler/init-${runner.startedAt - 60_000}-0a1b2c3d`;
    const live = `toddler/init-${runner.startedAt + 1}-4e5f6a7b`;
    const path = (branch: string) => join(managed, branch.replace("/", "-"));
    for (const branch of [dead, live]) {
      git("branch", branch);
      git("worktree", "add", "-q", path(branch), branch);
    }
    runner.gitCommand = async (_file, args = []) => git(...args);
    await runner.sweep();
    assert.equal(existsSync(path(dead)), false);
    assert.equal(git("branch", "--list", dead), "");
    assert.equal(existsSync(path(live)), true);
    assert.equal(git("branch", "--list", live), `+ ${live}`);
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

test("startup removes detached managed verify worktrees and landed branches offline, leaving temporary worktrees alone", async () => {
  const root = mkdtempSync(join(process.cwd(), ".cleanup-test-"));
  const previousTmpdir = process.env.TMPDIR;
  process.env.TMPDIR = join(root, "temporary");
  try {
    const { runner, events, state } = fixture({}, root);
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
    const detached = join(root, ".sandcastle/worktrees/toddler-verify-2-abc");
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
  } finally {
    if (previousTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmpdir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("startup finds detached verify worktrees when the checkout sits under a managed verify worktree", async () => {
  const verifyRoot = join(
    fixture().runner.root,
    ".sandcastle/worktrees/toddler-verify-260-abc",
  );
  const { runner, events } = fixture({}, verifyRoot);
  const detached = join(
    verifyRoot,
    ".sandcastle/worktrees/toddler-verify-2-abc",
  );
  runner.tracker.issues = async () => {
    throw new Error("offline");
  };
  const base = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    if (args.join(" ") === "worktree list --porcelain -z")
      return `worktree ${detached}\0HEAD abc\0detached\0\0`;
    return base(file, args, options);
  };
  await runner.sweep();
  const calls = events.map((e) => e.slice(1).join(" "));
  assert.ok(calls.includes(`worktree remove --force ${detached}`));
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

test("a landed issue's worktrees, branches, tracking ref and remote branch are deleted; a failing delete is only logged", async () => {
  const { runner, events, state } = fixture({
    landing: "request",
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
  const { runner, state } = fixture({ landing: "request", forge: "github" });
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
    landing: "hold",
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
