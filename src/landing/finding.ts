// Owns landing a written finding through the landing setting; leaves numbering and the file's shape to the tracker.
import type { Config } from "../config/index.ts";
import type { Delivered, Forge } from "../forge/index.ts";
import type { Finding, Tracker } from "../tracker/index.ts";

// The host writes the finding as an issue file, then lands its commit: a request, or a direct push when landing is `push`.
// `hold` leaves the branch for a person. No agent session touches the file.
export async function landFinding(
  deps: { tracker: Tracker; forge: Forge; config: Pick<Config, "landing"> },
  finding: Finding,
  role: string,
  label: "toddler" | "adult",
  base: string,
  signal?: AbortSignal,
): Promise<{ number: number; branch: string; delivered?: Delivered }> {
  const { tracker, forge, config } = deps;
  if (!tracker.writeFinding)
    throw new Error("This tracker cannot write findings");
  const written = await tracker.writeFinding(finding, role, label, base);
  if (config.landing === "hold")
    return { number: written.number, branch: written.branch };
  const delivered = await forge.deliver({
    signal,
    branch: written.branch,
    sha: written.sha,
    base,
    issue: written.number,
    title: `Add ${role} finding ${written.number}: ${finding.title}`.slice(
      0,
      200,
    ),
    body: `## Summary\n\nThe ${role} role found a problem. toddler's host wrote it as ${written.file}.\n`,
  });
  return { number: written.number, branch: written.branch, delivered };
}
