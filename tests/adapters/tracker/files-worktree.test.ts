import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { landingRepo } from "../../landing-repo.ts";
import {
  command,
  type Command,
} from "../../../src/infrastructure/utils/index.ts";
import { inWorktree } from "../../../src/adapters/tracker/files/commit.ts";

// Tests of the files tracker's throwaway host worktrees, on a real repository.

// The bug: three findings written at once failed about one run in ten. git worktree add and remove read every
// worktree's entry under .git/worktrees without a lock, and one died reading another writer's half-written or
// half-deleted entry.
test("writers running at once never overlap their worktree adds and removes, and each worktree goes", async () => {
  const repo = landingRepo();
  let running = 0;
  let most = 0;
  const git: Command = async (file, args = [], options) => {
    const admin =
      args[0] === "worktree" && (args[1] === "add" || args[1] === "remove");
    if (admin) most = Math.max(most, ++running);
    try {
      return await command(file, args, options);
    } finally {
      if (admin) running--;
    }
  };
  const used = await Promise.all(
    ["a", "b", "c"].map((name) =>
      inWorktree(
        repo.root,
        git,
        "main",
        `toddler-${name}-`,
        async (directory) => directory,
      ),
    ),
  );
  assert.equal(most, 1);
  assert.equal(new Set(used).size, 3);
  for (const directory of used) assert.equal(existsSync(directory), false);
  assert.equal(
    repo.git("worktree", "list", "--porcelain").match(/^worktree /gm)?.length,
    1,
  );
});

// The same bug was hidden: when add failed, the cleanup's remove failed too, and only its "is not a working tree" showed.
test("a worktree add that fails rejects with its own error", async () => {
  const repo = landingRepo();
  await assert.rejects(
    inWorktree(repo.root, command, "no-such-branch", "toddler-", async () => {
      assert.fail("the edit never runs without a worktree");
    }),
    /invalid reference: no-such-branch/,
  );
});
