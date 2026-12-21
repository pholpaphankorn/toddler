// Validates the finder output before any finding can enter the host gate.
import type { State } from "../jobs/index.ts";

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
  repro?: string;
  // Titles of other findings in the same block that must land first (refactoring role).
  blockedBy?: string[];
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
    !/[\r\n\u2028\u2029]/.test(expected.quote) &&
    nonempty(value.actual) &&
    record(environment) &&
    [
      environment.commit,
      environment.node,
      environment.git,
      environment.macos,
    ].every(nonempty) &&
    nonempty(value.evidence) &&
    value.evidence.replace(/(?:\r\n|\r|\n)$/, "").split(/\r\n|\r|\n/).length <=
      40 &&
    strings(value.acceptance) &&
    typeof value.handsOn === "boolean" &&
    typeof value.adult === "boolean" &&
    ["none", "outside-repository", "delete-important-data"].includes(
      value.askBefore as string,
    ) &&
    (fingerprint.role !== "security" || typeof value.private === "boolean") &&
    (value.private === undefined || typeof value.private === "boolean") &&
    (value.repro === undefined || typeof value.repro === "string") &&
    (value.blockedBy === undefined || strings(value.blockedBy, 0)) &&
    (decision === undefined ||
      (record(decision) &&
        nonempty(decision.question) &&
        strings(decision.options, 2) &&
        nonempty(decision.recommendation)))
  );
}

// The tag of the block a finder ends with; the finder prompts take it from here.
export const FINDINGS_TAG = "sandcastle-findings";

// A malformed block is discarded as a whole and counted once, without retaining its contents.
export function checkFindings(text: string, state: State): Finding[] {
  try {
    const open = `<${FINDINGS_TAG}>`;
    const close = `</${FINDINGS_TAG}>`;
    // Only a tag whose body starts with "{" is a block; prose mentions are ignored.
    const real = new RegExp(`<${FINDINGS_TAG}>\\s*\\{`);
    const found = real.exec(text);
    if (!found) throw new Error("Invalid findings block");
    const payload = text.slice(found.index + open.length).trimStart();
    let inString = false;
    let escaped = false;
    let depth = 0;
    let end = -1;
    if (payload[0] !== "{") throw new Error("Invalid findings block");
    for (let i = 0; i < payload.length; i++) {
      const char = payload[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === "{" || char === "[") depth++;
      else if (char === "}" || char === "]") {
        if (--depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end < 0) throw new Error("Invalid findings block");
    const value: unknown = JSON.parse(payload.slice(0, end));
    const tail = payload.slice(end).trimStart();
    if (!tail.startsWith(close) || real.test(tail.slice(close.length)))
      throw new Error("Invalid findings block");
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
export * from "./dedupe.ts";
export * from "./caps.ts";
export * from "./label.ts";
export * from "./decision.ts";
