// Gives each finding one label by the host's rule: adult, toddler by a quote found on the base commit, ask a person (issue 277), or toddler by toddler's own decision.
import { matchesGlob } from "node:path";
import type { Finding } from "./index.ts";
import { DECISION_MARKER, decisionLines } from "./decision.ts";

export type Labelled =
  | { label: "adult"; hands: true }
  | { label: "toddler"; by: "quote" }
  | { label: "toddler"; by: "decision" }
  | { label: "ask" };

// Reads a file as it is on the base commit; undefined when it is not there.
export type ReadBase = (path: string) => string | undefined;

// Quotable sources: a closed adult issue's Decision section lives in the issue files under specs.
const SOURCES = [
  "README.md",
  "GLOSSARY.md",
  "AGENTS.md",
  "CLAUDE.md",
  ".sandcastle/specs/**/*.md",
];
// Whether a step only a person can do is needed is the finding's own handsOn/adult flag; the host does not guess from free text.

const clean = (path: string) => path.replace(/^\.\//, "");

export const quotable = (path: string) =>
  SOURCES.some((glob) => matchesGlob(clean(path), glob));

// True when the quoted line is, whole, a line of a quotable file on the base commit.
export function quoteFound(finding: Finding, read: ReadBase): boolean {
  const { path, quote } = finding.expected;
  if (!quotable(path)) return false;
  const text = read(clean(path));
  const want = quote.trim();
  if (text === undefined || want === "") return false;
  // A decision issue counts only once closed, and only by what a person recorded under Decision.
  if (text.includes(DECISION_MARKER))
    return (
      /^status:\s*closed\s*$/m.test(text) && decisionLines(text).includes(want)
    );
  return text.split(/\r\n|\r|\n/).some((line) => line.trim() === want);
}

export function labelFinding(
  finding: Finding,
  read: ReadBase,
  askPaths: string[],
): Labelled {
  if (finding.adult || finding.handsOn) return { label: "adult", hands: true };
  if (quoteFound(finding, read)) return { label: "toddler", by: "quote" };
  const file = clean(finding.fingerprint.file);
  if (
    finding.askBefore !== "none" ||
    askPaths.some((glob) => matchesGlob(file, glob))
  )
    return { label: "ask" };
  return { label: "toddler", by: "decision" };
}

// The section of a toddler-by-decision issue that records toddler's choice.
export const decisionSection = (finding: Finding) =>
  `## Decision toddler made\n\n${finding.decision?.recommendation ?? "Toddler chose the smallest change that satisfies the expected behaviour above."}`;

// The candidate the caps count and the tracker writes for a labelled finding.
// An ask finding is an adult decision plus its toddler follow-up, so it must carry a decision; any other label never does.
export function candidateFor(
  finding: Finding,
  labelled: Labelled,
): { finding: Finding; labels: ("adult" | "toddler")[] } {
  if (labelled.label === "ask") {
    if (!finding.decision)
      throw new Error(
        "An undecided finding needs a decision: a question, options and a recommendation",
      );
    return { finding, labels: ["adult", "toddler"] };
  }
  return {
    finding: { ...finding, decision: undefined },
    labels: [labelled.label],
  };
}

// What the run summary says about findings toddler decided for itself.
export const decidedSummary = (titles: string[]) =>
  titles.length
    ? `Decisions toddler made (${titles.length}):\n${titles.map((t) => `- ${t}`).join("\n")}`
    : "";
