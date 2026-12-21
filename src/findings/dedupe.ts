// Decides, before a finding is written, whether it is new, a regression, or already known; leaves labelling and writing to the caller.
import type { State } from "../jobs/index.ts";
import type { Finding } from "./index.ts";

const DAY = 86_400_000;
export const REGRESSION_DAYS = 90;

// An issue as the tracker reports it: open or closed, with its key read from its body.
export interface KnownIssue {
  number: number;
  title: string;
  state: "open" | "closed";
  // Any label: `toddler` and `adult` issues both count.
  labels?: string[];
  key?: string;
  closedAt?: number;
  // Closed as won't fix.
  wontfix?: boolean;
}

export type Dedupe =
  | { action: "file" }
  | { action: "skip" }
  | { action: "regression"; of: number };

export const norm = (text: string) =>
  text.toLowerCase().replace(/\s+/g, " ").trim();

// Role, rule or charter, file and symbol; never a line number, so moving code keeps the key.
export const findingKey = (print: Finding["fingerprint"]) =>
  [print.role, print.rule, print.file, print.symbol].map(norm).join("|");

export const keyMarker = (print: Finding["fingerprint"]) =>
  `<!-- toddler-key: ${findingKey(print)} -->`;

// What a writer adds to an issue body so a later dedupe reads the key back and sees a regression's origin.
export const findingNotes = (finding: {
  fingerprint?: Finding["fingerprint"];
  regressionOf?: number;
  repro?: string;
}) =>
  [
    finding.repro ? `Repro command: \`${finding.repro.trim()}\`` : "",
    finding.regressionOf ? `Regression of #${finding.regressionOf}.` : "",
    finding.fingerprint ? keyMarker(finding.fingerprint) : "",
  ].filter(Boolean);

export const readKey = (body: string | null | undefined) =>
  [...(body ?? "").matchAll(/^<!-- toddler-key: (.+?) -->$/gm)].at(-1)?.[1];

const words = (title: string) =>
  new Set(
    norm(title)
      .replace(/[^\p{L}\p{N} ]/gu, "")
      .split(" "),
  );

// Near when the titles share at least 80% of their words.
function near(a: string, b: string) {
  const x = words(a);
  const y = words(b);
  let shared = 0;
  for (const word of x) if (y.has(word)) shared++;
  return shared / Math.max(x.size, y.size) >= 0.8;
}

export function dedupeFinding(
  finding: Finding,
  known: KnownIssue[],
  state: State,
  now: number,
): Dedupe {
  const key = findingKey(finding.fingerprint);
  const same = known.filter((issue) => issue.key === key);
  if (same.some((issue) => issue.state === "open")) return { action: "skip" };
  if (same.some((issue) => issue.wontfix)) return { action: "skip" };
  const recent = same
    .filter(
      (issue) =>
        issue.closedAt !== undefined &&
        now - issue.closedAt <= REGRESSION_DAYS * DAY,
    )
    .sort((a, b) => b.closedAt! - a.closedAt!)[0];
  if (recent) return { action: "regression", of: recent.number };
  const role = norm(finding.fingerprint.role);
  const twin = known.find(
    (issue) =>
      issue.state === "open" &&
      issue.key?.split("|")[0] === role &&
      near(issue.title, finding.title),
  );
  if (twin) {
    const list = (state.nearDuplicates ??= []);
    // A nightly run that meets the same finding again records it once.
    if (
      !list.some(
        (n) =>
          n.role === role && n.title === finding.title && n.of === twin.number,
      )
    )
      list.push({ role, title: finding.title, of: twin.number });
    return { action: "skip" };
  }
  return { action: "file" };
}
