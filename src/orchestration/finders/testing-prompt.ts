// Owns the testing role's prompt and its rules: the charters, the charter line, the host's rule check and the reproduce sentence. Leaves running the session and filing its findings to other files.
import type { Finding } from "../../domain/findings/index.ts";

// The testing role's charters, in the order a session picks one: the first that applies wins.
export const charters = [
  "a spec whose last issue landed since the last session",
  "failing or flaky tests on the base",
  "the least-covered module",
  "a risk from the product factors of the heuristic test strategy model",
  "a docs walkthrough",
] as const;
export type Charter = (typeof charters)[number];

// The charter named on the first line of a report ("Charter: <charter>" or "Charter: red base"), if it names a known one.
export function parseCharter(report: string): Charter | "red base" | undefined {
  const line = /^\W*Charter:\W*(.+?)\W*$/im.exec(report)?.[1]?.toLowerCase();
  if (line === "red base") return "red base";
  return charters.find((charter) => charter === line);
}

// The host's check of the testing role's rules: a red base keeps one finding, and every finding's first acceptance criterion is the reproduce sentence. Returns what stays and how many were dropped.
export function checkTestingRules(
  charter: Charter | "red base" | undefined,
  findings: Finding[],
): { kept: Finding[]; dropped: number } {
  const kept = (
    charter === "red base" ? findings.slice(0, 1) : findings
  ).filter((f) => f.acceptance[0] === REPRODUCE_THEN_PASS);
  return { kept, dropped: findings.length - kept.length };
}

export const REPRODUCE_THEN_PASS =
  "a test reproduces this and fails on the base branch, then passes";

// The testing role's prompt for one finder session: read-only work on the landed base, ending in one findings block.
// lastSession is the ISO time the previous session ran, if the host knows it.
export function finderPrompt(
  baseBranch: string,
  baseSha: string,
  lastSession?: string,
): string {
  return (
    `You are the testing role. Explore this repository at \`${baseSha}\` (\`${baseBranch}\`) for real defects, within one session of at most 90 minutes.\n` +
    `Write no code, create no branch and commit nothing: whatever you change in this worktree is thrown away. You have no forge token.\n` +
    `Start by running the test suite on the base branch, before you pick a charter. If the base is red, report exactly one finding about the red base and stop: no other finding, no charter.\n` +
    `Otherwise pick one charter, the first that applies, in this order:\n` +
    charters.map((charter, i) => `${i + 1}. ${charter}\n`).join("") +
    (lastSession
      ? `The last session ran at ${lastSession}.\n`
      : `No earlier session is known, so every spec whose issues have all landed counts as landed since the last session.\n`) +
    `Name the charter you chose in the first line of your report, exactly \`Charter: <charter as listed above>\`, or \`Charter: red base\` when the base is red.\n` +
    `Every finding's first acceptance criterion reads exactly: "${REPRODUCE_THEN_PASS}".\n` +
    `Each finding quotes the exact base line its expected behaviour rests on (expected.path, expected.quote), or says none exists.\n` +
    `Mark a finding adult when a person must do it. For a decision you cannot settle from a quoted line, give the question, the options and your recommendation in askBefore.\n` +
    `End with exactly one block: <sandcastle-findings>{"findings":[...]}</sandcastle-findings>, each finding with title, kind, severity, fingerprint {role, rule, file, symbol}, steps, expected {path, quote}, actual, environment {commit, node, git, macos}, evidence, acceptance, handsOn, adult, askBefore, and a repro command that fails on this base. An empty list is a fine answer.\n`
  );
}
