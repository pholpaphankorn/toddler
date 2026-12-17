// One security pass: a session only when due, its checked findings routed to a public or private destination. The caller hands `shared` to the shared finding gate.
import type { State } from "../jobs.ts";
import { checkFindings, type Finding } from "../findings/index.ts";
import {
  isPublic,
  routeSecurity,
  type Destinations,
  type PrivateVault,
} from "./disclosure.ts";
import { sendToProvider, type DataClass } from "./charter.ts";
import { securityPrompt } from "./prompts.ts";
import {
  markSecuritySession,
  securityDue,
  type Alert,
  type Scanner,
} from "./scan.ts";

export * from "./scan.ts";
export * from "./disclosure.ts";
export * from "./prompts.ts";
export * from "./charter.ts";
export * from "./redteam.ts";

export interface PassDeps {
  state: State;
  // The host's scan results; no agent ran them.
  scan: () => Promise<{ alerts: Alert[]; failed: string[] }>;
  commit: string;
  changed: string[];
  sensitive: string[];
  now: number;
  vault: PrivateVault;
  to: Destinations;
  // The read-only finder session; it receives only the vault-guarded prompt.
  agent: (prompt: string) => Promise<string>;
  // Data classes the prompt carries beyond the threat-model text; each must be allowed by the charter, or nothing is sent.
  classes?: DataClass[];
  // The host's own check that a finding is real (a replay); never a model.
  verify: (finding: Finding) => Promise<boolean>;
}
export type { Scanner };

// A session's output: only security findings the host verified are routed.
export async function routeOutput(
  output: string,
  deps: Pick<PassDeps, "state" | "verify" | "to">,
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

export async function securityPass(deps: PassDeps) {
  const { alerts, failed } = await deps.scan();
  const due = securityDue(
    deps.state,
    alerts,
    deps.changed,
    deps.sensitive,
    deps.now,
  );
  if (!due) return { due, failed, shared: [] as Finding[] };
  const prompt = securityPrompt(due, deps.vault);
  const output = await sendToProvider(deps.classes ?? [], () =>
    deps.agent(prompt),
  );
  const routed = await routeOutput(output, deps);
  markSecuritySession(deps.state, due, deps.commit, deps.now);
  return { due, failed, ...routed };
}
