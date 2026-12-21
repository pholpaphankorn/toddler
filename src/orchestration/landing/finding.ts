// Owns landing a written finding and an approved plan through the landing setting; leaves numbering, the file's shape and the commit's contents to the tracker.
import type { Config } from "../../domain/config/index.ts";
import type { Delivered, Forge } from "../../adapters/forge/index.ts";
import {
  once,
  type NewIssue,
  type PlanChange,
  type Tracker,
} from "../../adapters/tracker/index.ts";

// The host writes the finding as an issue file on the forge's fetched base ref, then lands its commit: a request, or a
// direct push when landing is `push` (`hold` still opens a request; a person merges it). No agent session touches the file.
// A forge that filed the issue itself has nothing to land: no delivery is returned.
// A push onto a base that moved writes the finding again on the new base.
export async function landFinding(
  deps: { tracker: Tracker; forge: Forge; config: Pick<Config, "landing"> },
  finding: NewIssue,
  role: string,
  label: "toddler" | "adult",
  baseBranch?: string,
  signal?: AbortSignal,
): Promise<{ number: number; delivered?: Delivered }> {
  const { tracker, forge } = deps;
  for (let attempt = 0; ; attempt++) {
    const base = once(() => forge.base(baseBranch));
    const filed = await tracker.writeFinding(finding, role, label, base);
    if (filed.landed === "applied") return { number: filed.number };
    const { branch, sha, file } = filed.landed;
    let delivered: Delivered;
    try {
      delivered = await forge.deliver({
        signal,
        branch,
        sha,
        base: (await base()).branch,
        issue: filed.number,
        title: `Add ${role} finding ${filed.number}: ${finding.title}`.slice(
          0,
          200,
        ),
        body: `## Summary\n\nThe ${role} role found a problem. toddler's host wrote it as ${file}.\n`,
      });
    } catch (error) {
      await tracker.markFindingPending(branch, true);
      throw error;
    }
    if (delivered.state === "landed" || delivered.state === "waiting")
      await tracker.markFindingPending(branch, false);
    if (
      delivered.state !== "landed" &&
      delivered.state !== "waiting" &&
      delivered.state !== "moved"
    )
      await tracker.discardFinding(branch);
    if (delivered.state === "moved") await tracker.discardFinding(branch);
    if (delivered.state !== "moved" || attempt >= 4)
      return { number: filed.number, delivered };
  }
}

// The host commits an approved plan on the forge's base and lands it as a finding is landed; anything but landed or waiting is an error, so the caller does not treat the plan as applied.
// A forge that applied the plan itself has nothing to land. The plan's branch only carries its commit to the delivery,
// so it is deleted once the delivery ends, however it ended: a plan written again is a new commit on a new branch.
export async function landPlan(
  deps: { tracker: Tracker; forge: Forge },
  changes: PlanChange[],
  baseBranch?: string,
  signal?: AbortSignal,
): Promise<void> {
  const { tracker, forge } = deps;
  const base = once(() => forge.base(baseBranch));
  const landed = await tracker.writePlan(changes, base);
  if (landed === "applied") return;
  let delivered: Delivered;
  try {
    delivered = await forge.deliver({
      signal,
      branch: landed.branch,
      sha: landed.sha,
      base: (await base()).branch,
      issue: changes[0].issue,
      title: "Apply approved planning changes",
      body: "## Summary\n\ntoddler's host applied the approved planning changes (priority and dependencies only).\n",
    });
  } finally {
    await tracker.discardFinding(landed.branch);
  }
  if (delivered.state !== "landed" && delivered.state !== "waiting")
    throw new Error(`plan not landed: ${delivered.state}`);
}
