// Validates the finder output before any finding can enter the host gate.
import type { State } from "../jobs.ts";

export interface Finding {
  title: string;
  kind: string;
  severity: string;
  fingerprint: { role: string; rule: string; file: string; symbol: string };
  steps: string[];
  expected: { path: string; quote: string };
  actual: string;
  environment: { commit: string; node: string; git: string; macos: string };
  evidence: string;
  acceptance: string[];
  handsOn: boolean;
  adult: boolean;
  askBefore: "none" | "outside-repository" | "delete-important-data";
  decision?: { question: string; options: string[]; recommendation: string };
  private?: boolean;
}

const nonempty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown, min = 1): value is string[] =>
  Array.isArray(value) && value.length >= min && value.every(nonempty);

function valid(value: unknown): value is Finding {
  if (!record(value)) return false;
  const { fingerprint, expected, environment, decision } = value;
  return (
    nonempty(value.title) &&
    nonempty(value.kind) &&
    nonempty(value.severity) &&
    record(fingerprint) &&
    [
      fingerprint.role,
      fingerprint.rule,
      fingerprint.file,
      fingerprint.symbol,
    ].every(nonempty) &&
    strings(value.steps) &&
    record(expected) &&
    nonempty(expected.path) &&
    nonempty(expected.quote) &&
    nonempty(value.actual) &&
    record(environment) &&
    [
      environment.commit,
      environment.node,
      environment.git,
      environment.macos,
    ].every(nonempty) &&
    nonempty(value.evidence) &&
    value.evidence.split(/\r\n|\r|\n/).length <= 40 &&
    strings(value.acceptance) &&
    typeof value.handsOn === "boolean" &&
    typeof value.adult === "boolean" &&
    ["none", "outside-repository", "delete-important-data"].includes(
      value.askBefore as string,
    ) &&
    (fingerprint.role !== "security" || typeof value.private === "boolean") &&
    (decision === undefined ||
      (record(decision) &&
        nonempty(decision.question) &&
        strings(decision.options, 2) &&
        nonempty(decision.recommendation)))
  );
}

// A malformed block is discarded as a whole and counted once, without retaining its contents.
export function checkFindings(text: string, state: State): Finding[] {
  try {
    const matches = [
      ...text.matchAll(
        /<sandcastle-findings>\s*([\s\S]*?)<\/sandcastle-findings>/g,
      ),
    ];
    if (matches.length !== 1) throw new Error("Invalid findings block");
    const value: unknown = JSON.parse(matches[0][1]);
    if (
      !record(value) ||
      !Array.isArray(value.findings) ||
      !value.findings.every(valid)
    )
      throw new Error("Invalid findings block");
    return value.findings;
  } catch {
    state.droppedFindings = (state.droppedFindings ?? 0) + 1;
    return [];
  }
}
