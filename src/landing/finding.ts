// Owns landing a written finding through the landing setting; leaves numbering and the file's shape to the tracker.
import type { Config } from "../config/index.ts";
import type { Delivered, Forge } from "../forge/index.ts";
import type { Finding, PlanChange, Tracker } from "../tracker/index.ts";

// The host writes the finding as an issue file on the forge's fetched base ref, then lands its commit: a request, or a
// direct push when landing is `push` (`hold` still opens a request; a person merges it). No agent session touches the file.
// A push onto a base that moved writes the finding again on the new base.
export async function landFinding(
  deps: { tracker: Tracker; forge: Forge; config: Pick<Config, "landing"> },
  finding: Finding,
  role: string,
  label: "toddler" | "adult",
  baseBranch?: string,
  signal?: AbortSignal,
): Promise<{ number: number; branch: string; delivered: Delivered }> {
  const { tracker, forge } = deps;
  if (!tracker.writeFinding)
    throw new Error("This tracker cannot write findings");
  for (let attempt = 0; ; attempt++) {
    const base = await forge.base(baseBranch);
    const written = await tracker.writeFinding(finding, role, label, base.ref);
    let delivered: Delivered;
    try {
      delivered = await forge.deliver({
        signal,
        branch: written.branch,
        sha: written.sha,
        base: base.branch,
        issue: written.number,
        title: `Add ${role} finding ${written.number}: ${finding.title}`.slice(
          0,
          200,
        ),
        body: `## Summary\n\nThe ${role} role found a problem. toddler's host wrote it as ${written.file}.\n`,
      });
    } catch (error) {
      await tracker.markFindingPending?.(written.branch, true);
      throw error;
    }
    if (delivered.state === "landed" || delivered.state === "waiting")
      await tracker.markFindingPending?.(written.branch, false);
    if (
      delivered.state !== "landed" &&
      delivered.state !== "waiting" &&
      delivered.state !== "moved"
    )
      await tracker.discardFinding?.(written.branch);
    if (delivered.state === "moved")
      await tracker.discardFinding?.(written.branch);
    if (delivered.state !== "moved" || attempt >= 4)
      return { number: written.number, branch: written.branch, delivered };
  }
}

// The host commits an approved plan on the forge's base and lands it as a finding is landed; anything but landed or waiting is an error, so the caller does not treat the plan as applied.
export async function landPlan(
  deps: { tracker: Tracker; forge: Forge },
  changes: PlanChange[],
  baseBranch?: string,
  signal?: AbortSignal,
): Promise<void> {
  const { tracker, forge } = deps;
  if (!tracker.writePlan) throw new Error("This tracker cannot write plans");
  const base = await forge.base(baseBranch);
  const written = await tracker.writePlan(changes, base.ref);
  const delivered = await forge.deliver({
    signal,
    branch: written.branch,
    sha: written.sha,
    base: base.branch,
    issue: written.issue,
    title: "Apply approved planning changes",
    body: "## Summary\n\ntoddler's host applied the approved planning changes (priority and dependencies only).\n",
  });
  if (delivered.state !== "landed" && delivered.state !== "waiting") {
    await tracker.discardFinding?.(written.branch);
    throw new Error(`plan not landed: ${delivered.state}`);
  }
}
