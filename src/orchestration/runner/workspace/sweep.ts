// Owns the sweep: which toddler worktrees and branches earlier work left behind and are safe to remove, and whether one is still owed. Leaves removing them to worktrees.ts, landed issues to landed.ts and when to sweep to its callers.
import { resolve } from "node:path";
import type { Issue } from "../../../domain/issues/index.ts";
import type { JobStore } from "../../../domain/jobs/index.ts";
import type { Activity } from "../control/index.ts";
import type { Outage } from "../outage/index.ts";
import type { Project } from "../project/index.ts";
import {
  bestEffort,
  parseWorktrees,
  removeBranch,
  worktreesOf,
} from "./worktrees.ts";

export type Sweeper = ReturnType<typeof createSweeper>;

export function createSweeper({
  project,
  activity,
  outage,
  store,
}: {
  project: Project;
  activity: Activity;
  outage: Outage;
  store: JobStore;
}) {
  // When this run was built, by its clock. A scratch sandbox's branch carries its creation time, so one created
  // earlier belongs to a process that died before discarding it (a kill -9 during a scoring or planning call).
  const startedAt = project.clock.now();
  // A backlog read failed, so branches of issues that left it are still to be swept.
  let pending = false;
  // The sweep running now; callers share it.
  let sweeping: Promise<void> | undefined;

  // Only toddler's named branches are eligible; unknown worktrees and the checkout are left alone.
  async function sweep(issues?: Issue[]): Promise<void> {
    if (sweeping) return sweeping;
    sweeping = sweepOnce(issues);
    try {
      await sweeping;
    } finally {
      sweeping = undefined;
    }
  }
  async function sweepOnce(issues?: Issue[]): Promise<void> {
    const git = (args: string[]) =>
      project.gitCommand("git", args, { cwd: project.root });
    let heads: string;
    try {
      heads = await git([
        "for-each-ref",
        "--format=%(refname)",
        "refs/heads/toddler/",
      ]);
    } catch (error) {
      console.error(
        `[cleanup] could not list branches: ${(error as Error).message}`,
      );
      return;
    }
    const names = heads
      .split("\n")
      .filter((name) => name.startsWith("refs/heads/"))
      .map((name) => name.slice("refs/heads/".length));
    const listing = await git(["worktree", "list", "--porcelain", "-z"]).catch(
      () => "",
    );
    for (const lines of parseWorktrees(listing)) {
      if (!lines.includes("detached")) continue;
      const name = lines[0].match(
        // One path segment only: a checkout under .sandcastle/worktrees/toddler-verify-N-… would otherwise match from its own path.
        /\/\.sandcastle\/worktrees\/(toddler-(?:verify-\d+-[^/]+|finder-\d+|(?:issue|local)-\d+))$/,
      )?.[1];
      if (
        name &&
        resolve(lines[0].slice("worktree ".length)) ===
          resolve(project.root, ".sandcastle/worktrees", name)
      )
        names.push(name.replace("toddler-", "toddler/"));
    }
    let backlog: Set<number> | undefined;
    for (const phase of [0, 1]) {
      if (
        phase === 1 &&
        names.some((name) => /^toddler\/(?:issue|local)-\d+$/.test(name))
      ) {
        try {
          const read =
            issues ??
            (await outage.guarded("sweep backlog", () =>
              outage.tracker.issues(),
            ));
          if (!read) throw new Error("backlog read is backing off");
          backlog = new Set(read.map((issue) => issue.number));
          pending = false;
        } catch (error) {
          pending = true;
          console.error(
            `[cleanup] could not read backlog: ${(error as Error).message}`,
          );
        }
      }
      for (const branch of new Set(names)) {
        const verify = /^toddler\/verify-(\d+)-/.exec(branch);
        const issue = /^toddler\/(?:issue|local)-(\d+)$/.exec(branch);
        const finder = /^toddler\/finder-\d+$/.test(branch);
        // Stage's throwaway sandboxes: toddler/init-<ms>-<8 hex>. This run's own are newer than startedAt and in use.
        const scratch = /^toddler\/init-(\d+)-[0-9a-f]{8}$/.exec(branch);
        const deadScratch = !!scratch && Number(scratch[1]) < startedAt;
        const number = Number((verify ?? issue)?.[1]);
        const job = store.state.jobs[number];
        if (
          verify || finder || scratch || job?.status === "landed"
            ? phase !== 0
            : phase !== 1
        )
          continue;
        if (
          (!verify && !issue && !finder && !deadScratch) ||
          branch === activity.findingBranch ||
          activity.isBusy(number)
        )
          continue;
        if (
          issue &&
          job?.status !== "landed" &&
          (!backlog || job?.attention || backlog.has(number))
        )
          continue;
        const worktrees = await worktreesOf(project, branch);
        const checkedOut = parseWorktrees(listing).some((lines) =>
          lines.includes(`branch refs/heads/${branch}`),
        );
        if (
          checkedOut &&
          !worktrees.some((path) =>
            parseWorktrees(listing).some(
              (lines) =>
                lines[0] === `worktree ${path}` &&
                lines.includes(`branch refs/heads/${branch}`),
            ),
          )
        )
          continue;
        await removeBranch(project, branch, worktrees);
      }
    }
    await bestEffort("prune worktrees", () => git(["worktree", "prune"]));
  }

  return {
    sweep,
    sweepPending: () => pending,
  };
}
