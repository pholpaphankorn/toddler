import { summarize } from "../../../src/domain/outcome/index.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue } from "../../runner-fixture.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AttentionError } from "../../../src/domain/jobs/index.ts";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { execFileSync } from "node:child_process";

test("sweep removes both moved and detached finder worktrees", async () => {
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
    const branch = "toddler/finder-9";
    const moved = join(managed, "moved");
    const detached = join(managed, "toddler-finder-9");
    git("branch", branch);
    git("worktree", "add", "-q", moved, branch);
    git("worktree", "add", "-q", "--detach", detached, "HEAD");
    const { runner } = fixture(
      {},
      {
        root,
        git:
          () =>
          async (_file, args = []) =>
            git(...args),
      },
    );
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
    const { runner } = fixture(
      {},
      {
        root,
        git:
          () =>
          async (_file, args = []) =>
            git(...args),
      },
    );
    const dead = `toddler/init-${runner.startedAt - 60_000}-0a1b2c3d`;
    const live = `toddler/init-${runner.startedAt + 1}-4e5f6a7b`;
    const path = (branch: string) => join(managed, branch.replace("/", "-"));
    for (const branch of [dead, live]) {
      git("branch", branch);
      git("worktree", "add", "-q", path(branch), branch);
    }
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
    symlinkSync(outside, join(managed, "toddler-finder-9"));
    const { runner } = fixture(
      {},
      {
        root,
        git:
          () =>
          async (_file, args = []) =>
            args.join(" ") === "worktree list --porcelain -z"
              ? `worktree ${join(managed, "toddler-finder-9")}\0detached\0\0`
              : git(...args),
      },
    );
    await runner.sweep();
    assert.equal(existsSync(outside), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("concurrent sweeps share a backlog read after local finder cleanup", async () => {
  const { runner, events, tracker } = fixture(
    {},
    {
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args[0] === "for-each-ref")
            return "refs/heads/toddler/finder-9\nrefs/heads/toddler/issue-8";
          return next(file, args, options);
        },
    },
  );
  let finish!: (issues: ReturnType<typeof issue>[]) => void;
  let reads = 0;
  tracker.issues = () => {
    reads++;
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  const first = runner.sweep();
  const second = runner.sweep();
  while (!finish) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 1);
  assert.ok(
    events.some((e) => e.join(" ") === "git branch -D toddler/finder-9"),
  );
  finish([]);
  await Promise.all([first, second]);
});

test("startup removes a moved managed finder worktree even with a same-named tag", async () => {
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
    const branch = "toddler/finder-9";
    const managed = join(root, ".sandcastle", "worktrees");
    mkdirSync(managed, { recursive: true });
    git("branch", branch);
    const moved = join(managed, "moved-finder");
    git("worktree", "add", "-q", moved, branch);
    git("tag", branch);
    const { runner } = fixture(
      {},
      {
        root,
        git:
          () =>
          async (_file, args = []) =>
            git(...args),
      },
    );
    await runner.sweep();
    assert.equal(existsSync(moved), false);
    assert.equal(git("branch", "--list", branch), "");
    assert.equal(git("tag", "--list", branch), branch);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a finder path containing a newline cannot remove a resumable worktree", async () => {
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
    const finder = keep + "\nextra";
    git("branch", "toddler/issue-1");
    git("branch", "toddler/finder-2");
    git("worktree", "add", "-q", keep, "toddler/issue-1");
    git("worktree", "add", "-q", finder, "toddler/finder-2");
    const { runner, tracker } = fixture(
      {},
      {
        root,
        git:
          () =>
          async (_file, args = []) =>
            git(...args),
      },
    );
    tracker.issues = async () => [issue(1)];
    await runner.sweep();
    assert.equal(existsSync(keep), true);
    assert.equal(existsSync(finder), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("startup preserves a finder worktree belonging to another checkout", async () => {
  const foreign = "/another-checkout/.sandcastle/worktrees/toddler-finder-9";
  const { runner, events } = fixture(
    {},
    {
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args[0] === "for-each-ref") return "refs/heads/toddler/finder-9";
          if (args.join(" ") === "worktree list --porcelain -z")
            return `worktree ${foreign}\0branch refs/heads/toddler/finder-9\0\0`;
          return next(file, args, options);
        },
    },
  );
  await runner.sweep();
  assert.ok(!events.some((e) => e.includes(foreign)));
  assert.ok(
    !events.some((e) => e.join(" ") === "git branch -D toddler/finder-9"),
  );
});

test("a failed startup backlog read is retried before scheduling exits", async () => {
  const { runner, events, tracker } = fixture(
    {},
    {
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args[0] === "for-each-ref") return "refs/heads/toddler/issue-9";
          if (args.join(" ") === "worktree list --porcelain -z")
            return listing("toddler/issue-9");
          return next(file, args, options);
        },
    },
  );
  let reads = 0;
  tracker.issues = async () => {
    if (++reads === 1) throw new Error("temporary failure");
    return [];
  };
  await runner.run("main");
  assert.ok(
    events.some((e) => e.join(" ") === "git branch -D toddler/issue-9"),
  );
});

test("startup keeps a resumable branch checked out in a stale issue directory", async () => {
  const path = worktree("toddler/issue-1");
  const { runner, events, state, tracker } = fixture(
    {},
    {
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args[0] === "for-each-ref")
            return "refs/heads/toddler/issue-1\nrefs/heads/toddler/issue-2";
          if (args.join(" ") === "worktree list --porcelain -z")
            return `worktree ${path}\0branch refs/heads/toddler/issue-2\0\0`;
          return next(file, args, options);
        },
    },
  );
  state.jobs[1] = { number: 1, status: "landed" } as never;
  state.jobs[2] = { number: 2, status: "review" } as never;
  tracker.issues = async () => [issue(2)];
  await runner.sweep();
  assert.ok(
    !events.some(
      (e) => e.slice(1).join(" ") === `worktree remove --force ${path}`,
    ),
  );
});

test("startup removes detached managed finder worktrees and landed branches offline, leaving temporary worktrees alone", async () => {
  const root = mkdtempSync(join(process.cwd(), ".cleanup-test-"));
  const previousTmpdir = process.env.TMPDIR;
  process.env.TMPDIR = join(root, "temporary");
  try {
    const detached = join(root, ".sandcastle/worktrees/toddler-finder-2");
    const temporary = join(tmpdir(), "elsewhere");
    const { runner, events, state, tracker } = fixture(
      {},
      {
        root,
        git:
          (next) =>
          async (file, args = [], options) => {
            if (args[0] === "for-each-ref")
              return "refs/heads/toddler/issue-1\nrefs/heads/toddler/issue-3";
            if (args.join(" ") === "worktree list --porcelain -z")
              return `worktree ${detached}\0HEAD abc\0detached\0\0worktree ${temporary}\0branch refs/heads/toddler/issue-1\0\0`;
            return next(file, args, options);
          },
      },
    );
    state.jobs[1] = {
      number: 1,
      branch: "toddler/issue-1",
      status: "landed",
      cleaned: true,
    } as never;
    tracker.issues = async () => {
      throw new Error("offline");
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

test("startup finds detached finder worktrees when the checkout sits under a managed finder worktree", async () => {
  const finderRoot = join(
    fixture().runner.root,
    ".sandcastle/worktrees/toddler-finder-260",
  );
  const detached = join(finderRoot, ".sandcastle/worktrees/toddler-finder-2");
  const { runner, events, tracker } = fixture(
    {},
    {
      root: finderRoot,
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args.join(" ") === "worktree list --porcelain -z")
            return `worktree ${detached}\0HEAD abc\0detached\0\0`;
          return next(file, args, options);
        },
    },
  );
  tracker.issues = async () => {
    throw new Error("offline");
  };
  await runner.sweep();
  const calls = events.map((e) => e.slice(1).join(" "));
  assert.ok(calls.includes(`worktree remove --force ${detached}`));
});

test("startup sweeps stale issue and finder branches but keeps resumable and attention work", async () => {
  const { runner, events, state, tracker, interrupt } = fixture(
    {},
    {
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args[0] === "for-each-ref")
            return [1, 2, 3, 4]
              .map((n) => `refs/heads/toddler/issue-${n}`)
              .concat("refs/heads/toddler/finder-2")
              .join("\n");
          if (args.join(" ") === "worktree list --porcelain -z")
            return (
              [1, 2, 3, 4].map((n) => listing(`toddler/issue-${n}`)).join("") +
              listing("toddler/finder-2")
            );
          return next(file, args, options);
        },
    },
  );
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
  tracker.issues = async () => [issue(2), issue(3)];
  interrupt();
  await runner.run("main");
  const calls = events.map((e) => e.slice(1).join(" "));
  for (const branch of [
    "toddler/issue-1",
    "toddler/issue-4",
    "toddler/finder-2",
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
  const { runner, events, state, tracker, forge } = fixture(
    {
      landing: "request",
      forge: "github",
    },
    {
      git:
        (next) =>
        async (file, args = [], options) => {
          const text = args.join(" ");
          if (text === "worktree list --porcelain -z")
            return listing("toddler/issue-1");
          if (args[0] === "for-each-ref") return "refs/heads/toddler/issue-1";
          if (text === "branch -D toddler/issue-1") throw new Error("busy");
          if (text.startsWith("push origin --delete")) {
            // The default git records the call itself, as the recorded event for this push.
            await next(file, args, options);
            throw new Error(
              "error: unable to delete 'x': remote ref does not exist",
            );
          }
          return next(file, args, options);
        },
    },
  );
  tracker.issues = async () => [issue(1)];
  await runner.run("main");
  const git = events
    .filter((e) => e[0] === "git")
    .map((e) => e.slice(1).join(" "));
  assert.equal(state.jobs[1].status, "landed");
  assert.ok(
    git.includes(`worktree remove --force ${worktree("toddler/issue-1")}`),
  );
  assert.ok(git.includes("update-ref -d refs/remotes/origin/toddler/issue-1"));
  assert.ok(git.includes("push origin --delete toddler/issue-1"));
});

test("an issue needing attention keeps its worktree and branches but loses ignored files", async () => {
  const cleaned: (string | undefined)[] = [];
  const { runner, events, state, tracker, fakeStage } = fixture(
    {},
    {
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args.join(" ") === "worktree list --porcelain -z")
            return listing("toddler/issue-1");
          if (args.join(" ") === "clean -fdX") {
            cleaned.push(options?.cwd);
            return "";
          }
          return next(file, args, options);
        },
    },
  );
  fakeStage.impl = async () => {
    throw new AttentionError("refused", "nope");
  };
  tracker.issues = async () => [issue(1)];
  await runner.run("main");
  assert.ok(state.jobs[1].attention);
  assert.deepEqual(cleaned, [worktree("toddler/issue-1")]);
  assert.ok(
    !events.some((e) => e[1] === "worktree" && e[2] === "remove") &&
      !events.some((e) => e[1] === "branch" && e[2] === "-D"),
  );
});

test("a hand-merged request landed by recheck is cleaned in the same pass", async () => {
  const { runner, events, state, tracker, forge } = fixture(
    {
      landing: "hold",
      forge: "github",
    },
    {
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args.join(" ") === "worktree list --porcelain -z")
            return listing("toddler/issue-1");
          return next(file, args, options);
        },
    },
  );
  state.jobs[1] = {
    number: 1,
    status: "approved",
    pr: "https://github.com/example/repo/pull/1",
    branch: "toddler/issue-1",
    baseBranch: "main",
    reviewedSha: "reviewed",
  } as never;
  forge.poll = async () => ({ state: "landed" });
  tracker.issues = async () => [];
  await runner.run("main");
  const git = events
    .filter((e) => e[0] === "git")
    .map((e) => e.slice(1).join(" "));
  assert.equal(state.jobs[1].status, "landed");
  assert.ok(
    git.includes(`worktree remove --force ${worktree("toddler/issue-1")}`),
  );
});
