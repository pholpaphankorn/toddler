// Owns merging the base into a job's branch on the host: the base, ancestry, the chain proof, the merge and its verify; leaves the merge fix round and delivering to merge-fix.ts and deliver.ts.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BaseFailed, forgeFacts } from "../../adapters/forge/index.ts";
import { AttentionError, type Job } from "../../domain/jobs/index.ts";
import { HostError } from "../../infrastructure/utils/index.ts";
import type { LandingParts } from "./index.ts";
import { MergeFixNeeded } from "./merge-fix.ts";
import { close } from "./deliver.ts";

// Whether a failed forge call is asked again. A local forge has no network to wait for: its errors surface at once.
export const retries = ({ project }: LandingParts): boolean =>
  !forgeFacts[project.config.forge].local;

// The forge's base branch; a rate limit sleeps and a transient failure backs off, then asks again.
// Under the landing lock (`locked`) it never waits: a failure throws BaseFailed so the caller backs off after the lock is released.
export async function base(
  parts: LandingParts,
  job: Job,
  signal: AbortSignal,
  locked = false,
) {
  for (;;) {
    try {
      await parts.outage.waitOpen();
      const base = await parts.outage.forge.base(job.baseBranch);
      parts.outage.recovered(`base #${job.number}`);
      return base;
    } catch (error) {
      if (
        signal.aborted ||
        !retries(parts) ||
        error instanceof AttentionError ||
        error instanceof HostError ||
        (await parts.outage.offlineAfter(error))
      )
        throw error;
      if (locked) throw new BaseFailed(error);
      const delay = await parts.outage.failed(`base #${job.number}`, error);
      if (delay) await parts.project.clock.wait(delay, signal);
      if (signal.aborted) throw error;
    }
  }
}
export async function ancestor(
  parts: LandingParts,
  older: string,
  newer: string,
): Promise<boolean> {
  try {
    await parts.project.git(["merge-base", "--is-ancestor", older, newer]);
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return false;
    throw error;
  }
}
// First-parent from sha down to reviewedSha: at most one close commit right on reviewedSha, then clean host merges
// of the base. Proven by recomputing each tree, never by trusting authors or messages.
export async function prove(
  parts: LandingParts,
  job: Job,
  sha: string,
  base: string,
): Promise<void> {
  const git = (args: string[]) => parts.project.git(args);
  const tree = (commit: string) => git(["rev-parse", `${commit}^{tree}`]);
  for (let commit = sha; commit !== job.reviewedSha;) {
    const [, first, second, ...more] = (
      await git(["rev-list", "--parents", "-n", "1", commit])
    ).split(" ");
    let expected: string | undefined;
    if (second && !more.length && (await ancestor(parts, second, base)))
      expected = await git(["merge-tree", "--write-tree", first, second])
        .then((output) => output.split("\n")[0])
        .catch((error) => {
          if (error.code === 1) return undefined; // conflicted: not a clean host merge
          throw error;
        });
    else if (first === job.reviewedSha && !second) {
      const closed = await close(parts, job);
      expected = closed && (await tree(closed));
    }
    if (!expected || expected !== (await tree(commit)))
      throw new AttentionError(
        "refused",
        `${commit} on ${job.branch} is neither the reviewed work nor a host merge or close commit; refusing to publish`,
      );
    commit = first;
  }
}
// A throwaway host worktree, so phol's checkout is never touched.
export async function merge(
  parts: LandingParts,
  job: Job,
  sha: string,
  base: string,
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "toddler-merge-"));
  try {
    await parts.project.git(["worktree", "add", "--detach", directory, sha]);
    try {
      await parts.project.gitCommand(
        "git",
        [
          "merge",
          "--no-ff",
          "--no-verify",
          "-m",
          `Merge ${job.baseBranch} into ${job.branch}`,
          base,
        ],
        { cwd: directory },
      );
    } catch (error) {
      if ((error as { code?: unknown }).code === 1)
        throw new MergeFixNeeded({ trigger: "conflict", base });
      throw new Error(
        `Host merge of ${job.baseBranch} (${base}) into ${job.branch} failed: ${(error as Error).message}`,
      );
    }
    return await parts.project.git(["rev-parse", "HEAD"], directory);
  } finally {
    await parts.project.git(["worktree", "remove", "--force", directory]);
    await rm(directory, { recursive: true, force: true });
  }
}
// The command is trusted, but what it runs is agent-written repo code: a sandbox with no agent, never the host.
export async function verify(
  parts: LandingParts,
  job: Job,
  sha: string,
  base: string,
  signal: AbortSignal,
): Promise<void> {
  const ended = parts.project.timing?.span("verify", job.number, {
    on: "merge",
  });
  let result;
  try {
    result = await parts.agents.verify(job, sha, signal);
  } catch (error) {
    ended?.({ result: "error" });
    throw error;
  }
  ended?.({ result: result.passed ? "passed" : "failed" });
  // The failure is in the merged result, so the round starts from the same merge.
  if (!result.passed)
    throw new MergeFixNeeded({
      trigger: "verify",
      base,
      output: result.output,
    });
}
// Landing by push with a merge method: the approved sha rebuilt on the base in a throwaway host worktree.
// The worktree is dropped, so no half-done rebase is left. Deliver merges the base in first, so a base conflict surfaces there, not here.
export async function rebuild(
  parts: LandingParts,
  job: Job,
  method: "merge" | "squash" | "rebase",
  sha: string,
  base: string,
  title: string,
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "toddler-rebuild-"));
  const git = (args: string[]) =>
    parts.project.gitCommand("git", args, { cwd: directory });
  try {
    await parts.project.git([
      "worktree",
      "add",
      "--detach",
      directory,
      method === "rebase" ? sha : base,
    ]);
    try {
      if (method === "rebase") await git(["rebase", "--no-verify", base]);
      else if (method === "merge")
        await git(["merge", "--no-ff", "--no-verify", "-m", title, sha]);
      else await git(["merge", "--squash", sha]);
    } catch (error) {
      // A merge fix round settles a conflict in a merge commit, which a plain rebase skips, so it conflicts again.
      // A branch that already holds the base has nothing left to replay: its proven tree goes on the base as one commit, never as merge history.
      if (
        method === "rebase" &&
        (error as { code?: unknown }).code === 1 &&
        (await parts.project
          .git(["merge-base", "--is-ancestor", base, sha])
          .then(
            () => true,
            (e) => {
              if (e.code === 1) return false;
              throw e;
            },
          ))
      )
        return parts.project.git([
          "commit-tree",
          `${sha}^{tree}`,
          "-p",
          base,
          "-m",
          title,
        ]);
      throw new Error(
        `Host ${method} of ${job.branch} onto ${job.baseBranch} (${base}) failed: ${(error as Error).message}`,
      );
    }
    // Squashing nothing means the base already holds the issue (a push that landed before a restart or a retry).
    if (method === "squash") {
      const empty = await git(["diff", "--cached", "--quiet"]).then(
        () => true,
        (error) => {
          if (error.code === 1) return false;
          throw error;
        },
      );
      if (empty) return base;
      await git(["commit", "--no-verify", "-m", title]);
    }
    const head = await parts.project.git(["rev-parse", "HEAD"], directory);
    if (head === base) return head;
    const [tree, reviewed] = await Promise.all([
      parts.project.git(["rev-parse", `${head}^{tree}`], directory),
      parts.project.git(["rev-parse", `${sha}^{tree}`]),
    ]);
    if (tree !== reviewed)
      throw new AttentionError(
        "refused",
        `Host ${method} of ${job.branch} onto ${job.baseBranch} (${base}) built a tree that differs from the reviewed one; refusing to publish`,
      );
    return head;
  } finally {
    await parts.project.git(["worktree", "remove", "--force", directory]);
    await rm(directory, { recursive: true, force: true });
  }
}
