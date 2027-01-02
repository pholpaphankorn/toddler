// Owns starting from a fresh checkout with no state: adopting toddler's open requests as approved jobs, deleting its branches that have none and recording what was started again. Leaves landing the adopted jobs to landing/ and finding stale local branches to workspace/.
import type { JobStore } from "../../../domain/jobs/index.ts";
import type { RunEnd } from "../../../domain/outcome/index.ts";
import { changesParentControl, holdReason } from "../../landing/index.ts";
import type { Outage } from "../outage/index.ts";
import type { Project } from "../project/index.ts";
import { forgeBase } from "./base.ts";
import type { Beginning } from "./index.ts";

export function createResumption({
  project: { root, config, git, gitCommand },
  outage,
  store,
  beginning,
}: {
  project: Project;
  outage: Outage;
  store: JobStore;
  beginning: Beginning;
}) {
  const { forge, tracker } = outage;
  // Set when the run rebuilt its state from the forge: what it adopted, deleted and started again.
  let resumed: RunEnd["resumed"];
  // Issues open when a resumed run began; only these count as started again.
  let known: Set<number> | undefined;

  // The number of a branch named exactly as toddler names its own, else undefined.
  function toddlerNumber(branch: string): number | undefined {
    const number = Number(/^toddler\/(?:issue|local)-(\d+)$/.exec(branch)?.[1]);
    return number && branch === tracker.branch(number) ? number : undefined;
  }
  // A fresh checkout has no state: adopt each open toddler request as an approved job, and delete a toddler branch
  // on the remote that has no request (a plain delete, never a force push). Best effort: a failed read resumes nothing.
  async function resume(): Promise<void> {
    if (
      Object.keys(store.state.jobs).length ||
      !forge.request ||
      !forge.openRequests
    )
      return;
    const found = {
      adopted: [] as number[],
      deleted: [] as string[],
      restarted: [] as number[],
    };
    resumed = found;
    known = new Set(
      (await tracker.issues().catch(() => [])).map((i) => i.number),
    );
    try {
      const { remote } = config;
      const open = await forge.openRequests();
      const requested = new Set(open.map((item) => item.branch));
      for (const item of open) {
        const number = toddlerNumber(item.branch);
        if (!number) continue;
        // One request failing to adopt must not abandon the rest.
        try {
          // Best effort, never forced: lets landing build on the pushed head.
          await gitCommand(
            "git",
            [
              "fetch",
              remote,
              `refs/heads/${item.branch}:refs/heads/${item.branch}`,
            ],
            { cwd: root },
          ).catch(() => "");
          const baseBranch = item.base || beginning.branch;
          const baseRef = (
            await forgeBase(outage, `base #${number}`, baseBranch)
          ).ref;
          // Where the request forked from the base; the tip only if that fails.
          const forkPoint = await git(["merge-base", baseRef, item.head])
            .then((sha) => sha.trim())
            .catch(() => "");
          const hold = await changesParentControl(git, baseRef, item.head);
          if (config.landing === "push" && !hold) continue;
          store.state.jobs[number] = {
            number,
            branch: item.branch,
            baseBranch,
            baseSha: forkPoint || (await git(["rev-parse", baseRef])),
            status: "approved",
            reviewRounds: 0,
            failedStages: 0,
            mergeFixRounds: 0,
            reviewedSha: item.head,
            deliveredSha: item.head,
            pr: item.url,
            ...(hold && { holdReason, holdReviewedSha: item.head }),
          };
          found.adopted.push(number);
        } catch (error) {
          console.error(`[resume] #${number}: ${(error as Error).message}`);
        }
      }
      if (found.adopted.length) store.save();
      if (config.landing === "push") return;
      const listed = await gitCommand(
        "git",
        ["ls-remote", "--heads", remote, "refs/heads/toddler/*"],
        { cwd: root },
      );
      for (const line of listed.split("\n")) {
        const branch = line.split("\t")[1]?.replace(/^refs\/heads\//, "");
        if (!branch || requested.has(branch) || !toddlerNumber(branch))
          continue;
        if (await forge.hasRequest(branch)) continue;
        await gitCommand("git", ["push", remote, "--delete", branch], {
          cwd: root,
        });
        found.deleted.push(branch);
      }
    } catch (error) {
      console.error(`[resume] ${(error as Error).message}`);
    }
  }

  return {
    resume,
    jobMade(number: number): void {
      if (known?.has(number)) resumed?.restarted.push(number);
    },
    report: () => ({ resumed }),
  };
}
