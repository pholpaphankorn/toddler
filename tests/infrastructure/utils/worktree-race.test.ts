// The bug: with several issues at work, a host git command such as the landing merge's `git worktree add` read a worktree
// another issue was still adding, died on its empty commondir, and stopped the issue for a person.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { rmSync } from "node:fs";
import {
  command,
  type Command,
} from "../../../src/infrastructure/utils/index.ts";
import { pastWorktreeAddsGit } from "../../../src/infrastructure/utils/index.ts";
import { landingRepo } from "../../landing-repo.ts";
import { halfAdd } from "../../half-added.ts";

function repo(t: TestContext) {
  const repo = landingRepo();
  t.after(() => rmSync(repo.top, { recursive: true, force: true }));
  return { ...repo, base: repo.git("rev-parse", "main") };
}
// The real git command, counting the times it runs.
function counted() {
  const runs: string[][] = [];
  const git: Command = (file, args = [], options) => {
    runs.push(args);
    return command(file, args, options);
  };
  return { git, runs };
}

test("a host git command that meets another worktree half added runs again once that add is done", async (t) => {
  const { root, top, git, base } = repo(t);
  const finish = halfAdd(root, "toddler-local-4", join(top, "issue-4"));
  const directory = join(top, "merge");
  const waits: number[] = [];
  const hostGit = pastWorktreeAddsGit(command, async (ms) => {
    waits.push(ms);
    finish();
  });
  await hostGit("git", ["worktree", "add", "--detach", directory, base], {
    cwd: root,
  });
  assert.equal(waits.length, 1);
  assert.equal(git("-C", directory, "rev-parse", "HEAD"), base);
});

test("a git command that fails for any other reason runs once", async (t) => {
  const { root, top } = repo(t);
  const { git, runs } = counted();
  const hostGit = pastWorktreeAddsGit(git, async () => {});
  await assert.rejects(
    hostGit(
      "git",
      ["worktree", "add", "--detach", join(top, "merge"), "no-such-commit"],
      { cwd: root },
    ),
    /no-such-commit/,
  );
  assert.equal(runs.length, 1);
});

test("a worktree whose add never finishes fails the command with git's error after a few tries", async (t) => {
  const { root, top, base } = repo(t);
  halfAdd(root, "killed", join(top, "killed"));
  const { git, runs } = counted();
  const hostGit = pastWorktreeAddsGit(git, async () => {});
  await assert.rejects(
    hostGit("git", ["worktree", "add", "--detach", join(top, "merge"), base], {
      cwd: root,
    }),
    /worktrees\/killed\/commondir/,
  );
  assert.ok(runs.length > 1, `ran ${runs.length} time(s)`);
});
