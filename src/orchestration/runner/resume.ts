// Owns starting from a fresh checkout with no state: adopting toddler's open requests as approved jobs, deleting its branches that have none and recording what was started again. Leaves landing the adopted jobs to landing/ and finding stale local branches to sweep.ts.
import type { Config } from "../../domain/config/index.ts";
import type { JobStore } from "../../domain/jobs/index.ts";
import type { Forge } from "../../adapters/forge/index.ts";
import type { Tracker } from "../../adapters/tracker/index.ts";
import type { Command } from "../../infrastructure/utils/index.ts";
import { changesParentControl, holdReason } from "../landing/index.ts";
import { forgeBase } from "./base.ts";
import type { Outage } from "./outage.ts";

export interface Resumption {
  // Set when a run rebuilt its state from the forge: what it adopted, deleted and started again.
  resumed?: { adopted: number[]; deleted: string[]; restarted: number[] };
  // Issues open when a resumed run began; only these count as started again.
  known?: Set<number>;
}

export interface ResumeDeps {
  root: string;
  config: Pick<Config, "remote" | "landing">;
  store: JobStore;
  forge: Forge;
  tracker: Tracker;
  outage: Pick<Outage, "guarded">;
  gitCommand: Command;
  resumption: Resumption;
  git(args: string[]): Promise<string>;
}

// A fresh checkout has no state: adopt each open toddler request as an approved job, and delete a toddler branch
// on the remote that has no request (a plain delete, never a force push). Best effort: a failed read resumes nothing.
export async function resume(
  deps: ResumeDeps,
  baseBranch: string,
): Promise<void> {
  const { store, forge, config } = deps;
  if (
    Object.keys(store.state.jobs).length ||
    !forge.request ||
    !forge.openRequests
  )
    return;
  const resumed = {
    adopted: [] as number[],
    deleted: [] as string[],
    restarted: [] as number[],
  };
  deps.resumption.resumed = resumed;
  deps.resumption.known = new Set(
    (await deps.tracker.issues().catch(() => [])).map((i) => i.number),
  );
  try {
    const { remote } = config;
    // The number of a branch named exactly as toddler names its own, else undefined.
    const toddlerNumber = (branch: string) => {
      const number = Number(
        /^toddler\/(?:issue|local)-(\d+)$/.exec(branch)?.[1],
      );
      return number && branch === deps.tracker.branch(number)
        ? number
        : undefined;
    };
    const open = await forge.openRequests();
    const requested = new Set(open.map((item) => item.branch));
    for (const item of open) {
      const number = toddlerNumber(item.branch);
      if (!number) continue;
      // One request failing to adopt must not abandon the rest.
      try {
        // Best effort, never forced: lets landing build on the pushed head.
        await deps
          .gitCommand(
            "git",
            [
              "fetch",
              remote,
              `refs/heads/${item.branch}:refs/heads/${item.branch}`,
            ],
            { cwd: deps.root },
          )
          .catch(() => "");
        const baseBranch_ = item.base || baseBranch;
        const baseRef = (await forgeBase(deps, `base #${number}`, baseBranch_))
          .ref;
        // Where the request forked from the base; the tip only if that fails.
        const forkPoint = await deps
          .git(["merge-base", baseRef, item.head])
          .then((sha) => sha.trim())
          .catch(() => "");
        const hold = await changesParentControl(
          (args) => deps.git(args),
          baseRef,
          item.head,
        );
        if (config.landing === "push" && !hold) continue;
        store.state.jobs[number] = {
          number,
          branch: item.branch,
          baseBranch: baseBranch_,
          baseSha: forkPoint || (await deps.git(["rev-parse", baseRef])),
          status: "approved",
          reviewRounds: 0,
          failedStages: 0,
          mergeFixRounds: 0,
          reviewedSha: item.head,
          deliveredSha: item.head,
          pr: item.url,
          ...(hold && { holdReason, holdReviewedSha: item.head }),
        };
        resumed.adopted.push(number);
      } catch (error) {
        console.error(`[resume] #${number}: ${(error as Error).message}`);
      }
    }
    if (resumed.adopted.length) store.save();
    if (config.landing === "push") return;
    const listed = await deps.gitCommand(
      "git",
      ["ls-remote", "--heads", remote, "refs/heads/toddler/*"],
      { cwd: deps.root },
    );
    for (const line of listed.split("\n")) {
      const branch = line.split("\t")[1]?.replace(/^refs\/heads\//, "");
      if (!branch || requested.has(branch) || !toddlerNumber(branch)) continue;
      if (await forge.hasRequest(branch)) continue;
      await deps.gitCommand("git", ["push", remote, "--delete", branch], {
        cwd: deps.root,
      });
      resumed.deleted.push(branch);
    }
  } catch (error) {
    console.error(`[resume] ${(error as Error).message}`);
  }
}
