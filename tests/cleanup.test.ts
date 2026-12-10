import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, realStage, stub } from "./runner-fixture.ts";
import { AttentionError } from "../src/jobs.ts";

const listing = (branch: string) =>
  `worktree /repo\nbranch refs/heads/main\n\nworktree /wt/${branch}\nbranch refs/heads/${branch}\n`;

test("a landed issue's worktrees, branches, tracking ref and remote branch are deleted; a failing delete is only logged", async () => {
  const { runner, events, state } = fixture({
    autoMerge: true,
    forge: "github",
  });
  const base = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    const text = args.join(" ");
    if (text === "worktree list --porcelain") return listing("toddler/issue-1");
    if (args[0] === "for-each-ref")
      return "toddler/issue-1\ntoddler/verify-1-abc\ntoddler/verify-2-abc";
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
  assert.ok(git.includes("worktree remove --force /wt/toddler/issue-1"));
  assert.ok(git.includes("branch -D toddler/verify-1-abc"));
  assert.ok(!git.includes("branch -D toddler/verify-2-abc"));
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
    if (args.join(" ") === "worktree list --porcelain")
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
  assert.deepEqual(cleaned, ["/wt/toddler/issue-1"]);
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
    if (args.join(" ") === "worktree list --porcelain")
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
  assert.ok(git.includes("worktree remove --force /wt/toddler/issue-1"));
});
