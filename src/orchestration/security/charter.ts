// Owns the privacy charter: which personal data toddler keeps, and which of it may reach a model provider. The threat-model review checks real data flows against it.
export type DataClass =
  | "issue-text"
  | "logs"
  | "timing-history"
  | "session-timestamps"
  | "vulnerability-details";

export interface ClassRule {
  source: string;
  storage: string;
  retention: string;
  purpose: string;
  // Whether this class may be sent to a model provider (the only way data leaves the Mac, besides the tracker and forge).
  toProvider: boolean;
  leavesMac: string;
  // Needs a person's approval for each use, in addition to `toProvider`.
  needsApproval?: boolean;
}

export const CHARTER: Record<DataClass, ClassRule> = {
  "issue-text": {
    source: "Tracker issues and comments",
    storage: "Tracker (local files or forge) and prompts built per stage",
    retention: "Kept by the tracker until a person deletes the issue",
    purpose: "Tell an agent what to build",
    toProvider: true,
    leavesMac: "Yes: to the model provider in agent prompts",
  },
  logs: {
    source: "Sandbox runs and verify output",
    storage: "Run logs on the Mac, masked of private details",
    retention: "Kept until a person deletes the run logs",
    purpose: "Diagnose failures and feed later stages",
    toProvider: true,
    leavesMac: "Yes: excerpts reach the provider in later prompts",
  },
  "timing-history": {
    source: "Host clock: stage durations",
    storage:
      ".sandcastle/logs/timing.jsonl in the project; its path is listed in a machine-wide registry",
    retention: "Kept in timing.jsonl until a person deletes the file",
    purpose: "Estimate time and schedule runs",
    toProvider: false,
    leavesMac:
      "No provider. Other projects on this Mac read its finished-issue records through the registry",
  },
  "session-timestamps": {
    source:
      "Local Claude Code and Codex session files (~/.claude/projects, ~/.codex/sessions), read in place only when readSessions is on (off by default)",
    storage:
      "Raw session files are not copied; only derived active person-minutes go into .sandcastle/logs/timing.jsonl",
    retention:
      "Derived minutes stay in timing.jsonl until a person deletes the file",
    purpose: "Measure active person-time per issue",
    toProvider: false,
    leavesMac:
      "No provider. Other projects on this Mac read the derived minutes through the registry",
  },
  "vulnerability-details": {
    source: "Unpublished security findings",
    storage:
      "Gitignored .sandcastle/security/private.jsonl on the Mac. Run logs are masked of a finding's text, file and symbol; only its kind, severity and rule name stay",
    retention: "Until a person clears the file after disclosure",
    purpose: "Let a person prepare a private disclosure",
    toProvider: false,
    leavesMac: "No",
    needsApproval: true,
  },
};

// Only a class the charter allows to reach a provider may; unpublished vulnerability details also need a person's approval.
export function mayReachProvider(cls: DataClass, approvedByPerson = false) {
  const rule = CHARTER[cls];
  return Boolean(rule?.toProvider) && (!rule.needsApproval || approvedByPerson);
}

// Sends only what the charter allows; throws otherwise so nothing leaves.
export async function sendToProvider<T>(
  cls: DataClass | DataClass[],
  send: () => Promise<T>,
  approvedByPerson = false,
): Promise<T> {
  for (const c of Array.isArray(cls) ? cls : [cls])
    if (!mayReachProvider(c, approvedByPerson))
      throw new Error(`The privacy charter does not allow ${c} to be sent`);
  return send();
}

export interface ObservedFlow {
  cls: string;
  toProvider: boolean;
}

// Names each flow that disagrees with the charter. Reports classes only, never values.
export function reviewFlows(flows: ObservedFlow[]): string[] {
  const out: string[] = [];
  for (const f of flows) {
    const rule = CHARTER[f.cls as DataClass];
    if (!rule) out.push(`${f.cls}: not in the privacy charter`);
    else if (f.toProvider && !rule.toProvider)
      out.push(`${f.cls}: sent to a provider but the charter forbids it`);
    else if (!f.toProvider && rule.toProvider)
      out.push(`${f.cls}: charter says it is sent, but no such flow found`);
  }
  return out;
}
