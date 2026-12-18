// Owns riding out a worktree another git process is still adding: telling that failure apart and running the git step again; leaves what the step does to its caller.
import type { Command } from "./process.ts";

// git writes a new worktree's admin folder one file at a time. A git command that lists worktrees at that moment reads the
// new entry's commondir while it is still empty, or just after a failed add removed it, and dies though nothing is wrong.
// worktree add, remove and list, branch -D and -f, and fetch all die before changing anything, so the step runs again once
// the other add is done. `worktree add -b` has made its branch by then; sandcastle's next try checks that branch out.
// git translates the words around the path, so only the path is matched.
const HALF_ADDED = /worktrees\/[^/\s]+\/commondir\b/;
// The other add finishes within microseconds. A permanently broken entry fails the same way each try, so it gives up.
const TRIES = 5;
// Random, so two steps that failed on the same add do not run again in step and meet a third add together.
const pause = () => 50 + Math.floor(Math.random() * 200);

function halfAddedWorktree(error: unknown): boolean {
  const { message, stderr } = (error ?? {}) as {
    message?: unknown;
    stderr?: unknown;
  };
  return HALF_ADDED.test(`${message ?? error}\n${stderr ?? ""}`);
}

export async function pastWorktreeAdds<T>(
  what: string,
  step: () => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<T> {
  for (let tried = 1; ; tried++) {
    try {
      return await step();
    } catch (error) {
      if (tried >= TRIES || !halfAddedWorktree(error)) throw error;
      console.log(
        `[worktree] ${what} read a worktree another git process was still adding; trying again`,
      );
      await wait(pause());
    }
  }
}

export const pastWorktreeAddsGit =
  (git: Command, wait: (ms: number) => Promise<void>): Command =>
  (file, args = [], options) =>
    pastWorktreeAdds(
      [file, ...args.slice(0, 2)].join(" "),
      () => git(file, args, options),
      wait,
    );
