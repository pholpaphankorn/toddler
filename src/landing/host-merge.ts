// Owns merging the base into a job's branch on the host: the base, ancestry, the chain proof, the merge and its verify; leaves the merge fix round and delivering to merge-fix.ts and Landing.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BaseFailed } from "../forge/index.ts";
import { CloseRefused } from "../tracker/index.ts";
import { AttentionError, type Job } from "../jobs.ts";
import { HostError } from "../stage/errors.ts";
import type { LandingDeps } from "./index.ts";
import { MergeFixNeeded } from "./merge-fix.ts";

export type HostMergeDeps = Pick<
  LandingDeps,
  | "git"
  | "gitCommand"
  | "verify"
  | "timing"
  | "tracker"
  | "forge"
  | "clock"
  | "online"
  | "failed"
  | "recovered"
  | "offlineAfter"
>;

// The host commits last handed to the forge on top of reviewedSha (host merges, close commit), if any.
export async function pushed(
  deps: HostMergeDeps,
  job: Job,
): Promise<string | undefined> {
  const sha = job.deliveredSha;
  if (
    sha &&
    sha !== job.reviewedSha &&
    (await ancestor(deps, job.reviewedSha!, sha))
  )
    return sha;
}
// The forge's base branch; a rate limit sleeps and a transient failure backs off, then asks again.
// Under the landing lock (`locked`) it never waits: a failure throws BaseFailed so the caller backs off after the lock is released.
export async function base(
  deps: HostMergeDeps,
  job: Job,
  signal: AbortSignal,
  locked = false,
) {
  for (;;) {
    try {
      await deps.online?.();
      const base = await deps.forge.base(job.baseBranch);
      deps.recovered?.(`base #${job.number}`);
      return base;
    } catch (error) {
      if (
        signal.aborted ||
        !deps.failed ||
        error instanceof AttentionError ||
        error instanceof HostError ||
        (await deps.offlineAfter?.(error))
      )
        throw error;
      if (locked) throw new BaseFailed(error);
      const delay = await deps.failed(`base #${job.number}`, error);
      if (delay) await deps.clock.wait(delay, signal);
      if (signal.aborted) throw error;
    }
  }
}
export async function ancestor(
  deps: HostMergeDeps,
  older: string,
  newer: string,
): Promise<boolean> {
  try {
    await deps.git(["merge-base", "--is-ancestor", older, newer]);
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return false;
    throw error;
  }
}
// The Tracker's SHA to deliver for reviewedSha; a refused close needs attention.
export async function close(
  deps: HostMergeDeps,
  job: Job,
): Promise<string | undefined> {
  try {
    return await deps.tracker.close(job.number, job.reviewedSha!);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOSPC") throw error;
    if (error instanceof CloseRefused)
      throw new AttentionError("refused", error.message);
    if (error instanceof HostError) throw error;
    throw new HostError((error as Error).message);
  }
}
// First-parent from sha down to reviewedSha: at most one close commit right on reviewedSha, then clean host merges
// of the base. Proven by recomputing each tree, never by trusting authors or messages.
export async function prove(
  deps: HostMergeDeps,
  job: Job,
  sha: string,
  base: string,
): Promise<void> {
  const git = (args: string[]) => deps.git(args);
  const tree = (commit: string) => git(["rev-parse", `${commit}^{tree}`]);
  for (let commit = sha; commit !== job.reviewedSha;) {
    const [, first, second, ...more] = (
      await git(["rev-list", "--parents", "-n", "1", commit])
    ).split(" ");
    let expected: string | undefined;
    if (second && !more.length && (await ancestor(deps, second, base)))
      expected = await git(["merge-tree", "--write-tree", first, second])
        .then((output) => output.split("\n")[0])
        .catch((error) => {
          if (error.code === 1) return undefined; // conflicted: not a clean host merge
          throw error;
        });
    else if (first === job.reviewedSha && !second) {
      const closed = await close(deps, job);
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
  deps: HostMergeDeps,
  job: Job,
  sha: string,
  base: string,
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "toddler-merge-"));
  try {
    await deps.git(["worktree", "add", "--detach", directory, sha]);
    try {
      await deps.gitCommand(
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
    return await deps.git(["rev-parse", "HEAD"], directory);
  } finally {
    await deps.git(["worktree", "remove", "--force", directory]);
    await rm(directory, { recursive: true, force: true });
  }
}
// The command is trusted, but what it runs is agent-written repo code: a sandbox with no agent, never the host.
export async function verify(
  deps: HostMergeDeps,
  job: Job,
  sha: string,
  base: string,
  signal: AbortSignal,
): Promise<void> {
  const ended = deps.timing?.span("verify", job.number, { on: "merge" });
  let result;
  try {
    result = await deps.verify(job, sha, signal);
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
