import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type LandingRepo = ReturnType<typeof landingRepo>;

// A real temp repo whose main is pushed to a bare remote; toddler/local-1 holds the reviewed work.
export function landingRepo() {
  const top = mkdtempSync(join(tmpdir(), "toddler-land-"));
  const root = join(top, "work");
  mkdirSync(root);
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = (branch: string, file: string, text = file) => {
    git("checkout", "-q", branch);
    writeFileSync(join(root, file), text);
    git("add", ".");
    git("commit", "-qm", file);
    return git("rev-parse", "HEAD");
  };
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", join(top, "remote")]);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("remote", "add", "origin", join(top, "remote"));
  writeFileSync(join(root, "base"), "base");
  git("add", ".");
  git("commit", "-qm", "base");
  git("push", "-q", "origin", "main");
  git("branch", "toddler/local-1");
  const reviewed = commit("toddler/local-1", "work");
  git("checkout", "-q", "main");
  return { top, root, git, commit, reviewed };
}

// Issue 1's file on toddler/local-1 with the given frontmatter status; reviewedSha moves to that commit.
export const issueFile = ".sandcastle/specs/1-landing/issues/1-thing.md";
export function withIssue(repo: LandingRepo, status: string) {
  mkdirSync(join(repo.root, ".sandcastle/specs/1-landing/issues"), {
    recursive: true,
  });
  const sha = repo.commit(
    "toddler/local-1",
    issueFile,
    `---\ntitle: Thing\nstatus: ${status}\nblocked_by: []\n---\nBody status: open\n`,
  );
  repo.git("checkout", "-q", "main");
  return sha;
}

// A clean host merge of a moved main into the reviewed work, as landing would make it.
export function hostMerge(repo: LandingRepo) {
  repo.commit("main", "other");
  repo.git("push", "-q", "origin", "main");
  repo.git("checkout", "-q", "--detach", repo.reviewed);
  repo.git(
    "merge",
    "-q",
    "--no-ff",
    "-m",
    "Merge main into toddler/local-1",
    "main",
  );
  const merge = repo.git("rev-parse", "HEAD");
  repo.git("checkout", "-q", "main");
  return merge;
}

export const pass = () => ({ exitCode: 0, stdout: "" });
export const quiet = async <T>(action: () => Promise<T>) => {
  const original = console.error;
  console.error = () => {};
  try {
    return await action();
  } finally {
    console.error = original;
  }
};
