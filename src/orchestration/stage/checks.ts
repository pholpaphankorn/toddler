// Owns the checks made after an agent finishes: dirty tree, reviewer commits, merge fix ancestry; leaves running the agent and the stage order to the Stage.
import type { Role } from "../../domain/config/index.ts";
import type { StageJob } from "./index.ts";
import { StageFailure } from "./errors.ts";
import { git, type SandboxHost } from "./sandbox.ts";

// A reviewer that committed: its commits are dropped and the review runs again.
export const REVIEWER_MODIFIED = "Reviewer modified commits; approval rejected";

// A reviewer only reports: its commits are dropped, and whatever it left uncommitted is thrown away.
export async function checkReviewer(
  host: SandboxHost,
  cwd: string,
  log: string,
  before: string,
  after: string,
): Promise<void> {
  const dirty =
    before !== after || (await git(host, ["status", "--porcelain"], cwd));
  if (dirty) {
    await git(host, ["reset", "--hard", before], cwd);
    await git(host, ["clean", "-fd"], cwd);
  }
  if (before !== after)
    throw new StageFailure(
      REVIEWER_MODIFIED,
      log,
      undefined,
      true,
      `Your last review committed to the branch; the host reset it to ${before}. Do not commit; report findings only.`,
    );
}

export async function checkDirtyTree(
  host: SandboxHost,
  cwd: string,
  log: string,
  role: Role,
): Promise<void> {
  const left = await git(host, ["status", "--porcelain"], cwd);
  if (left) {
    const message = `${role} left uncommitted files; worktree preserved for continuation`;
    if (role !== "implementation") throw new Error(message);
    // Never committed by the host: the agent commits or deletes them.
    const paths = left
      .split("\n")
      .filter(Boolean)
      // The command trims stdout, so the first line may lack its leading space.
      .map((line) => line.replace(/^[ MADRCU?!]{1,2} /, ""));
    throw new StageFailure(
      message,
      log,
      undefined,
      true,
      `You left uncommitted files in the worktree. Commit them if they belong to the change, or delete them:\n${paths.join("\n")}`,
    );
  }
}

export async function checkMergeFix(
  host: SandboxHost,
  cwd: string,
  log: string,
  job: StageJob,
  before: string,
  after: string,
): Promise<void> {
  if (!job.mergeFix) return;
  // The round starts over from where it began, told which check failed.
  const failedCheck = async (check: string) => {
    await git(host, ["reset", "--hard", before], cwd);
    await git(host, ["clean", "-fd"], cwd);
    return new StageFailure(
      check,
      log,
      undefined,
      true,
      `Your last merge fix round failed a host check: ${check}. The host reset the branch to where the round began; try again.`,
    );
  };
  const contains = (commit: string) =>
    git(host, ["merge-base", "--is-ancestor", commit, after], cwd).then(
      () => true,
      (error) => {
        if ((error as { code?: unknown }).code !== 1) throw error;
        return false;
      },
    );
  if (!(await contains(job.reviewedSha!)))
    throw await failedCheck(
      `Merge fix round dropped approved work: ${job.reviewedSha} is not in the new head`,
    );
  if (job.mergeFix.base && !(await contains(job.mergeFix.base)))
    throw await failedCheck(
      `Merge fix round did not commit the merge of ${job.mergeFix.base}`,
    );
  if (job.mergeFix.from && !(await contains(job.mergeFix.from)))
    throw await failedCheck(
      `Merge fix round dropped the pushed head ${job.mergeFix.from}`,
    );
  // --remerge-diff skips octopus merges.
  if (
    await git(
      host,
      ["rev-list", "--min-parents=3", `${job.reviewedSha}..${after}`],
      cwd,
    )
  )
    throw await failedCheck(
      "Merge fix round made a merge with more than two parents; merge only the pinned base",
    );
}
