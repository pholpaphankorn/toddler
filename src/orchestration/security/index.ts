// Owns the routing of one security session's output: only the findings the host verified are routed, each to a public or private destination. The session itself runs in src/orchestration/finders/security.ts; this folder's index re-exports the security files it reads.
import { checkFindings, type Finding } from "../../domain/findings/index.ts";
import type { State } from "../../domain/jobs/index.ts";
import { isPublic, routeSecurity, type Destinations } from "./disclosure.ts";

export * from "./scan.ts";
export * from "./disclosure.ts";
export * from "./prompts.ts";
export * from "./charter.ts";
export * from "./redteam.ts";

// A session's output: only security findings the host verified are routed.
export async function routeOutput(
  output: string,
  deps: {
    state: State;
    verify: (finding: Finding) => Promise<boolean>;
    to: Destinations;
  },
) {
  const real: Finding[] = [];
  for (const finding of checkFindings(output, deps.state)) {
    if (finding.fingerprint.role !== "security") continue;
    // Unverified details are in the session log too: mask them from now on.
    if (!isPublic(finding)) deps.to.vault.add(finding);
    if (await deps.verify(finding)) real.push(finding);
  }
  return routeSecurity(real, deps.to);
}
