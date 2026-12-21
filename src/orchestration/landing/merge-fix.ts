// Owns the merge fix round: the error that asks for one and the round's cap and job state; leaves finding the trigger and the host merge to the host merge and Landing.
import {
  AttentionError,
  type Job,
  type JobStore,
} from "../../domain/jobs/index.ts";
import type { Config } from "../../domain/config/index.ts";
import type { LandingEvent } from "./index.ts";

// Something an agent can fix blocks the merge: the job goes back for a merge fix round.
export class MergeFixNeeded extends Error {
  fix: NonNullable<Job["mergeFix"]>;
  constructor(fix: NonNullable<Job["mergeFix"]>) {
    super(`merge fix: ${fix.trigger}`);
    this.fix = fix;
  }
}

export interface MergeFixDeps {
  store: JobStore;
  config: Config;
}

// One trigger = one round; the job leaves landing and takes a slot ahead of fresh issues.
// The round starts from the pushed head (`from`), so its result fast-forwards the PR branch.
export async function mergeFix(
  deps: MergeFixDeps,
  job: Job,
  fix: NonNullable<Job["mergeFix"]>,
  from: string | undefined,
): Promise<LandingEvent> {
  if (from) fix = { ...fix, from };
  if (job.mergeFixRounds >= deps.config.maxMergeFixRounds)
    throw new AttentionError(
      "merge-fix-cap",
      `Merge fix round limit reached (${fix.trigger}); needs human attention${fix.trigger === "verify" && fix.output && /^\s*not ok\b/m.test(fix.output) ? `\n\n${fix.output}` : ""}`,
    );
  deps.store.persist(job, {
    status: "implementation",
    mergeFix: fix,
    sizeBase: fix.base ?? job.sizeBase,
    mergeFixRounds: job.mergeFixRounds + 1,
    reviewRounds: 0,
    failedStages: 0,
    feedback: undefined,
  });
  console.log(
    `[issue #${job.number}] ${fix.trigger}: merge fix round ${job.mergeFixRounds}`,
  );
  return "merge-fix";
}
