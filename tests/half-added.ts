// A worktree caught partway through `git worktree add`, for tests of the git commands that meet one.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The entry as git leaves it after making and locking its admin folder, making `folder` and writing gitdir, at the moment it
// has created commondir but not yet written it. Returns git's next step, which ends the moment.
export function halfAdd(root: string, id: string, folder: string): () => void {
  const admin = join(root, ".git", "worktrees", id);
  mkdirSync(admin, { recursive: true });
  writeFileSync(join(admin, "locked"), "initializing\n");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(admin, "gitdir"), `${join(folder, ".git")}\n`);
  writeFileSync(join(admin, "commondir"), "");
  return () => writeFileSync(join(admin, "commondir"), "../..\n");
}
