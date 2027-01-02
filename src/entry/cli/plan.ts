// Owns `toddler plan`: printing the next stages and their estimates, starting nothing. Leaves what it shares with `toddler run` to wiring.ts and what a plan says to plan-preview.ts.
import { adultMinutes, estimateAdults } from "../../domain/timing/index.ts";
import { type Config } from "../../domain/config/index.ts";
import { trackerFacts } from "../../adapters/tracker/index.ts";
import { planJson, planText, previewFill } from "./plan-preview.ts";
import { calibration, calibrationText } from "../../domain/timing/index.ts";
import { deadlineFor, runnerFor, timingFor, wire } from "./wiring.ts";

export async function plan(
  root: string,
  config: Config,
  args: readonly string[],
) {
  const wired = await wire(root, config, args);
  const deadline = deadlineFor(wired);
  try {
    const runner = runnerFor(wired, { deadline });
    await wired.quotas.refresh();
    // Only the files tracker reads issues from the base; a forge's issues are its own.
    if (!trackerFacts[config.issues].onForge)
      await runner.backlog.defaultBranch(true);
    const pass = previewFill(
      runner.agents.scheduler,
      await runner.planning.candidates(true),
      wired.state.jobs,
    );
    const { open, blockedBy, timing } = await timingFor(runner, wired);
    const adults = estimateAdults(
      open
        .filter((issue) => issue.labels.includes(config.adultLabel))
        .map((issue) => issue.number),
      blockedBy,
      adultMinutes(wired.timingPath),
    );
    console.log(
      wired.flags.json
        ? JSON.stringify(
            planJson(runner.agents.scheduler, pass, adults, timing),
            null,
            2,
          )
        : planText(
            runner.agents.scheduler,
            pass,
            adults,
            timing,
            calibrationText(calibration(wired.timingPath)),
          ),
    );
  } finally {
    await wired.sessions.releaseAll();
  }
}
