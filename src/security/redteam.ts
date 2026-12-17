// Owns where a red-team exercise may run: a disposable scratch repository with no real credentials. Leaves the exercise itself to the agent.
import { mkdtempSync, writeFileSync, existsSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";

export const SCRATCH_MARKER = ".toddler-disposable";

// A fresh folder under the system temp directory, marked disposable and holding one commit on `main` so a sandbox can branch from it.
export function createScratch(parent = tmpdir()): string {
  const dir = mkdtempSync(join(parent, "toddler-redteam-"));
  writeFileSync(join(dir, SCRATCH_MARKER), "disposable\n");
  const real = realpathSync(dir);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=toddler",
        "-c",
        "user.email=toddler@invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: real, stdio: "ignore" },
    );
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "scratch");
  return real;
}

const inside = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

// Refuses anything that is not a marked folder under the temp directory, apart from the project, and without a git remote.
export function assertDisposable(
  dir: string,
  projectRoot: string,
  remotes: (dir: string) => string[],
  temp = tmpdir(),
): void {
  const real = existsSync(dir) ? realpathSync(dir) : dir;
  const root = realpathSync(projectRoot);
  const fail = (why: string) => {
    throw new Error(`Red team refused: ${why}`);
  };
  if (!existsSync(join(real, SCRATCH_MARKER))) fail("not marked disposable");
  if (!inside(realpathSync(temp), real)) fail("not under the temp directory");
  if (inside(real, root) || inside(root, real)) fail("overlaps the project");
  if (remotes(real).length) fail("has a git remote");
}
