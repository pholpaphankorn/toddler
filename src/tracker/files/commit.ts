// Owns the host's throwaway worktrees and the commit of the spec folder made in one: the one place a host commit is built; leaves what each commit says to its job.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Command } from "../../utils/index.ts";

// Runs git in `cwd`, with the program name the process runner expects.
export const gitIn =
  (git: Command, cwd: string) =>
  (...args: string[]) =>
    git("git", args, { cwd });

// Runs `edit` in a throwaway worktree at `base`, removed afterwards, so the user's checkout is never touched.
export async function inWorktree<T>(
  root: string,
  git: Command,
  base: string,
  prefix: string,
  edit: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  try {
    await gitIn(git, root)("worktree", "add", "--detach", directory, base);
    return await edit(directory);
  } finally {
    await gitIn(git, root)("worktree", "remove", "--force", directory);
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
