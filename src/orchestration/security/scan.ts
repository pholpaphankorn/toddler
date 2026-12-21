// Owns the host-side security scans and the decision to start an agent session from them. No agent sees the repository here.
import { matchesGlob } from "node:path";
import { execFile } from "node:child_process";
import type { State } from "../../domain/jobs/index.ts";
import { norm } from "../../domain/findings/index.ts";

export interface Alert {
  scanner: string;
  rule: string;
  file: string;
  symbol: string;
  // Never holds a matched secret or exploit detail: parsers keep only what names the alert.
  message: string;
  // A dependency advisory is already published; a secret or static-analysis alert is not.
  published: boolean;
}
export interface Scanner {
  name: string;
  command: string;
  args: string[];
  parse(stdout: string): Alert[];
}
// Runs a command on the host, in `cwd`. Scanners get no agent, no model and no tracker.
export type Exec = (
  command: string,
  args: string[],
  cwd: string,
) => Promise<{ code: number; stdout: string }>;

// A non-zero exit is a result (scanners exit that way on findings); only a command that cannot run is an error.
export const hostExec: Exec = (command, args, cwd) =>
  new Promise((done, fail) =>
    execFile(
      command,
      args,
      { cwd, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) =>
        error && typeof error.code !== "number"
          ? fail(error)
          : done({ code: error ? (error.code as number) : 0, stdout }),
    ),
  );

const json = (text: string): any => JSON.parse(text.trim() || "{}");

export const scanners: Scanner[] = [
  {
    name: "npm-audit",
    command: "npm",
    args: ["audit", "--json"],
    parse: (out) =>
      Object.entries(json(out).vulnerabilities ?? {}).map(
        ([pkg, v]: [string, any]) => ({
          scanner: "npm-audit",
          rule: String(v.severity ?? "unknown"),
          file: "package-lock.json",
          symbol: pkg,
          message: `Dependency ${pkg} has a published advisory (${v.severity}).`,
          published: true,
        }),
      ),
  },
  {
    name: "gitleaks",
    command: "gitleaks",
    args: [
      "detect",
      "--no-banner",
      "--report-format",
      "json",
      "--report-path",
      "-",
    ],
    parse: (out) =>
      (out.trim() ? JSON.parse(out) : []).map((r: any) => ({
        scanner: "gitleaks",
        rule: String(r.RuleID),
        file: String(r.File),
        symbol: String(r.Fingerprint ?? r.StartLine),
        // r.Secret and r.Match are dropped on purpose.
        message: `A possible secret (${r.RuleID}) is in ${r.File}.`,
        published: false,
      })),
  },
  {
    name: "semgrep",
    command: "semgrep",
    args: ["scan", "--json", "--quiet", "--metrics=off", "--config", "auto"],
    parse: (out) =>
      (json(out).results ?? []).map((r: any) => ({
        scanner: "semgrep",
        rule: String(r.check_id),
        file: String(r.path),
        symbol: String(r.start?.line ?? 0),
        message: `Static analysis rule ${r.check_id} matched in ${r.path}.`,
        published: false,
      })),
  },
];

// Scanners usually exit non-zero when they find something, so the output decides; one that cannot be read is reported as failed.
export async function runScans(
  list: Scanner[],
  exec: Exec,
  cwd: string,
): Promise<{ alerts: Alert[]; failed: string[] }> {
  const alerts: Alert[] = [];
  const failed: string[] = [];
  for (const scanner of list)
    try {
      const { stdout } = await exec(scanner.command, scanner.args, cwd);
      alerts.push(...scanner.parse(stdout));
    } catch {
      failed.push(scanner.name);
    }
  return { alerts, failed };
}

export const alertKey = (a: Alert) =>
  [a.scanner, a.rule, a.file, a.symbol].map(norm).join("|");

export const newAlerts = (alerts: Alert[], state: State) => {
  const seen = new Set(state.securitySeen ?? []);
  return alerts.filter((a) => !seen.has(alertKey(a)));
};

export const markSeen = (alerts: Alert[], state: State) => {
  state.securitySeen = [
    ...new Set([...(state.securitySeen ?? []), ...alerts.map(alertKey)]),
  ];
};

export const sensitiveChanges = (changed: string[], globs: string[]) =>
  changed.filter((file) =>
    globs.some((g) => matchesGlob(file.replace(/^\.\//, ""), g)),
  );

const WEEK = 7 * 86_400_000;

export type SecurityDue =
  | { reason: "findings"; alerts: Alert[] }
  | { reason: "sensitive"; files: string[] }
  | { reason: "threat-model" };

// An agent session starts only for a new alert, a change to a sensitive path, or the weekly threat model; a quiet night starts none.
export function securityDue(
  state: State,
  alerts: Alert[],
  changed: string[],
  sensitive: string[],
  now: number,
): SecurityDue | undefined {
  const fresh = newAlerts(alerts, state);
  if (fresh.length) return { reason: "findings", alerts: fresh };
  const files = sensitiveChanges(changed, sensitive);
  if (files.length) return { reason: "sensitive", files };
  const last = state.lastThreatModel ? Date.parse(state.lastThreatModel) : 0;
  if (now - last >= WEEK) return { reason: "threat-model" };
  return undefined;
}

export function markSecuritySession(
  state: State,
  due: SecurityDue,
  commit: string,
  now: number,
) {
  if (due.reason === "findings") markSeen(due.alerts, state);
  if (due.reason === "threat-model")
    state.lastThreatModel = new Date(now).toISOString();
  // A session for alerts alone did not look at the changed files, so their commit stays until a sensitive or quiet-night session does.
  if (due.reason !== "findings" || !state.securityCommit)
    state.securityCommit = commit;
}

// The weekly red-team exercise is its own session, in a scratch repository.
export const redTeamDue = (state: State, now: number) =>
  now - (state.lastRedTeam ? Date.parse(state.lastRedTeam) : 0) >= WEEK;
