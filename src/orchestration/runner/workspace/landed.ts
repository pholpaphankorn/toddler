// Owns tidying up after one issue: deleting everything a landed one left, once, and the ignored files of one that needs attention. Leaves branches with no job to sweep.ts.
import { forgeFacts } from "../../../adapters/forge/index.ts";
import type { Job, JobStore } from "../../../domain/jobs/index.ts";
import type { Project } from "../project/index.ts";
import { bestEffort, removeBranch, worktreesOf } from "./worktrees.ts";

// Landed jobs are cleaned once, then flagged in state.json: worktrees, local and verify branches, the tracking ref, the merged remote branch, saved verify output.
export async function cleanLanded(
  project: Project,
  store: JobStore,
): Promise<void> {
  const { config, root, gitCommand } = project;
  const { remote } = config;
  const git = (args: string[]) => gitCommand("git", args, { cwd: root });
  for (const job of Object.values(store.state.jobs)) {
    if (job.status !== "landed" || job.cleaned) continue;
    const verifyPrefix = `toddler/verify-${job.number}-`;
    const heads = await git([
      "for-each-ref",
      "--format=%(refname)",
      "refs/heads/toddler/",
    ]).catch(() => "");
    const branches = [
      job.branch,
      ...heads
        .split("\n")
        .filter((name) => name.startsWith(`refs/heads/${verifyPrefix}`))
        .map((name) => name.slice("refs/heads/".length)),
    ];
    for (const branch of branches)
      await removeBranch(project, branch, await worktreesOf(project, branch));
    await bestEffort(`delete tracking ref ${remote}/${job.branch}`, () =>
      git(["update-ref", "-d", `refs/remotes/${remote}/${job.branch}`]),
    );
    // Landing by push never published the issue branch: one of that name on the remote is someone else's.
    if (!forgeFacts[config.forge].local && (!job.landedByPush || job.pr))
      await bestEffort(`delete remote branch ${job.branch}`, () =>
        git(["push", remote, "--delete", job.branch]).catch((error) => {
          // Already gone is success.
          if (
            !/remote ref does not exist|unable to delete .*does not exist/i.test(
              String((error as Error).message),
            )
          )
            throw error;
        }),
      );
    store.persist(job, {
      cleaned: true,
      verification: undefined,
      ...(job.mergeFix && {
        mergeFix: { ...job.mergeFix, output: undefined },
      }),
    });
  }
}
// The worktree and branches stay for a person; ignored files (node_modules, builds) do not.
export async function cleanIgnored(project: Project, job: Job): Promise<void> {
  const [worktree] = await worktreesOf(project, job.branch);
  if (worktree)
    await bestEffort(`clean ignored files of #${job.number}`, () =>
      project.gitCommand("git", ["clean", "-fdX"], { cwd: worktree }),
    );
}
