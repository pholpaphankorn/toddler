// Owns finding toddler's own worktrees and removing them with their branches, each step logged when it fails and never thrown. Leaves which ones go to sweep.ts and landed.ts.
import { lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Project } from "../project/index.ts";

// A cleanup step never stops an issue or the run: a failure is logged.
export async function bestEffort(what: string, step: () => Promise<unknown>) {
  try {
    await step();
  } catch (error) {
    console.error(`[cleanup] could not ${what}: ${(error as Error).message}`);
  }
}
// The lines of each worktree in a `git worktree list --porcelain -z`.
export function parseWorktrees(listing: string): string[][] {
  return listing.split("\0\0").map((block) => block.split("\0"));
}
// Toddler's worktrees of a branch; none when they cannot be listed.
export async function worktreesOf(
  { root, gitCommand }: Pick<Project, "root" | "gitCommand">,
  branch: string,
): Promise<string[]> {
  try {
    const listing = await gitCommand(
      "git",
      ["worktree", "list", "--porcelain", "-z"],
      { cwd: root },
    );
    const canonical = (path: string) => {
      try {
        return realpathSync(path);
      } catch {
        return resolve(path);
      }
    };
    const managed = canonical(join(root, ".sandcastle", "worktrees"));
    const expected = resolve(
      join(root, ".sandcastle", "worktrees", branch.replaceAll("/", "-")),
    );
    const temp = canonical(tmpdir());
    return parseWorktrees(listing)
      .filter((lines) => {
        const raw = resolve(lines[0]?.slice("worktree ".length) ?? "");
        const path = canonical(raw);
        try {
          if (lstatSync(raw).isSymbolicLink()) return false;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
        }
        const attached = lines.find((line) => line.startsWith("branch "));
        return (
          path !== temp &&
          !path.startsWith(temp + "/") &&
          path.startsWith(managed + "/") &&
          (attached
            ? attached === `branch refs/heads/${branch}`
            : lines.includes("detached") &&
              raw === expected &&
              path === expected)
        );
      })
      .map((lines) => lines[0].slice("worktree ".length));
  } catch {
    return [];
  }
}
export async function removeBranch(
  project: Pick<Project, "root" | "gitCommand">,
  branch: string,
  worktrees: string[],
): Promise<void> {
  const git = (args: string[]) =>
    project.gitCommand("git", args, { cwd: project.root });
  for (const worktree of worktrees)
    await bestEffort(`remove worktree ${worktree}`, () =>
      git(["worktree", "remove", "--force", worktree]),
    );
  await bestEffort(`delete branch ${branch}`, () =>
    git(["branch", "-D", branch]),
  );
}
