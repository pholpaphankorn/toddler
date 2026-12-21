// Owns putting the testing role's prompt together and its rules: the charters, the charter line, the host's rule check and the reproduce sentence. Leaves running the session and filing its findings to other files.
import { FINDINGS_TAG, type Finding } from "../../domain/findings/index.ts";
import {
  joinPrompts,
  prompt,
  type Prompt,
} from "../../infrastructure/utils/index.ts";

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
// own is the project's own instructions (roles.testing.prompt), which take the place of the bundled ones. lastSession is the ISO time the previous session ran, if the host knows it.
export function finderPrompt(
  own: Prompt | undefined,
  baseBranch: string,
  baseSha: string,
  lastSession?: string,
) {
  return joinPrompts(
    [
      own ?? prompt("testing/instructions"),
      prompt("testing/rules#base", {
        baseSha,
        baseBranch,
        charters: charters
          .map((charter, i) => `${i + 1}. ${charter}`)
          .join("\n"),
      }),
      lastSession
        ? prompt("testing/rules#last-session", { lastSession })
        : prompt("testing/rules#first-session"),
      prompt("testing/rules", {
        reproduce: REPRODUCE_THEN_PASS,
        findingsTag: FINDINGS_TAG,
      }),
    ],
    "\n",
    "\n",
  );
}
