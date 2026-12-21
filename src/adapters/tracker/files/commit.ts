// Owns the host's throwaway worktrees and the commit of the spec folder made in one: the one place a host commit is built; leaves what each commit says to its job.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Command } from "../../../infrastructure/utils/index.ts";

// Runs git in `cwd`, with the program name the process runner expects.
export const gitIn =
  (git: Command, cwd: string) =>
  (...args: string[]) =>
    git("git", args, { cwd });

// git worktree add and remove each read every worktree's entry under .git/worktrees without a lock, so one that runs
// while another adds or removes a worktree can die on a half-written or half-deleted entry ("failed to read
// .git/worktrees/<name>/commondir"). This process runs its adds and removes one at a time; the edits between them
// still run side by side.
let worktreeTurn: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(step: () => Promise<T>): Promise<T> {
  const turn = worktreeTurn.then(step);
  // The next step waits for this one to end, failed or not; the caller still gets its failure.
  worktreeTurn = turn.catch(() => undefined);
  return turn;
}

// Runs `edit` in a throwaway worktree at `base`, removed afterwards, so the user's checkout is never touched.
export async function inWorktree<T>(
  root: string,
  git: Command,
  base: string,
  prefix: string,
  edit: (directory: string) => Promise<T>,
): Promise<T> {
  const run = gitIn(git, root);
  const directory = await mkdtemp(join(tmpdir(), prefix));
  // A failed add leaves no worktree: removing it would fail too, and its "is not a working tree" would hide add's error.
  let added = false;
  try {
    await oneAtATime(() => run("worktree", "add", "--detach", directory, base));
    added = true;
    return await edit(directory);
  } finally {
    if (added)
      await oneAtATime(() => run("worktree", "remove", "--force", directory));
    await rm(directory, { recursive: true, force: true });
  }
}

// Commits every change under .sandcastle/specs in the worktree and returns the new commit's SHA.
export async function commitSpecs(
  git: Command,
  directory: string,
  message: string,
): Promise<string> {
  const run = gitIn(git, directory);
  await run("add", "-A", ".sandcastle/specs");
  await run("commit", "--no-verify", "-qm", message);
  return run("rev-parse", "HEAD");
}
