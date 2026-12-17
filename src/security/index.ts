// One nightly security pass: host scans, a session only when due, checked findings routed to a public or private destination. The caller hands `shared` to the shared finding gate.
import type { State } from "../jobs.ts";
import { checkFindings, type Finding } from "../findings/index.ts";
import {
  routeSecurity,
  type Destinations,
  type PrivateVault,
} from "./disclosure.ts";
import { securityPrompt } from "./prompts.ts";
import {
  markSecuritySession,
  runScans,
  securityDue,
  type Exec,
  type Scanner,
} from "./scan.ts";

export * from "./scan.ts";
export * from "./disclosure.ts";
export * from "./prompts.ts";
export * from "./redteam.ts";

export interface PassDeps {
  state: State;
  scanners: Scanner[];
  exec: Exec;
  cwd: string;
  commit: string;
  changed: string[];
  sensitive: string[];
  now: number;
  vault: PrivateVault;
  to: Destinations;
  // The read-only finder session; it receives only the vault-guarded prompt.
  agent: (prompt: string) => Promise<string>;
  // The host's own check that a finding is real (a replay); never a model.
  verify: (finding: Finding) => Promise<boolean>;
}

export async function securityPass(deps: PassDeps) {
  const { alerts, failed } = await runScans(deps.scanners, deps.exec, deps.cwd);
  const due = securityDue(
    deps.state,
    alerts,
    deps.changed,
    deps.sensitive,
    deps.now,
  );
  if (!due) return { due, failed, shared: [] as Finding[] };
  const output = await deps.agent(securityPrompt(due, deps.vault));
  const checked = checkFindings(output, deps.state);
  const real: Finding[] = [];
  for (const finding of checked)
    if (finding.fingerprint.role === "security" && (await deps.verify(finding)))
      real.push(finding);
  const routed = routeSecurity(real, deps.to);
  markSecuritySession(deps.state, due, deps.commit, deps.now);
  return { due, failed, ...routed };
}
