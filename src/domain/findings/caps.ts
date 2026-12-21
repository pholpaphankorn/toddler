// Decides which findings that passed the gate are written now and which wait, by each role's caps and open-issue limits.
import type { IssueCap } from "../config/index.ts";
import type { State } from "../jobs/index.ts";
import type { Finding } from "./index.ts";
import { findingKey, norm, type KnownIssue } from "./dedupe.ts";

export type Label = "toddler" | "adult";
// A finding ready to write, with the label of each issue it becomes: a decision issue and its follow-up are ["adult", "toddler"] and are held together.
export interface Candidate {
  finding: Finding;
  labels: Label[];
}
export interface Filed {
  role: string;
  label: Label;
  at: number;
  run: string;
}
export interface Limits {
  issueCap: IssueCap;
  openIssueLimit: number;
  adultIssueCap: IssueCap;
  adultOpenLimit: number;
}

const HOUR = 3_600_000;
const day = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};
const inWindow = (cap: IssueCap, f: Filed, now: number, run: string) =>
  cap.per === "run"
    ? f.run === run
    : cap.per === "hour"
      ? f.at > now - HOUR && f.at <= now
      : day(f.at) === day(now);

// Returns the candidates to write now, in order. The rest stay in state.heldFindings, older first, and are offered again on the next call.
// The caller writes them; it passes `known` (the tracker's open and closed issues) and `run`, an id that changes at each toddler run.
export function applyCaps(
  state: State,
  fresh: Candidate[],
  known: KnownIssue[],
  limits: Limits,
  now: number,
  run: string,
): Candidate[] {
  const filed = (state.filedFindings ?? []).filter(
    (f) => f.run === run || now - f.at < 48 * HOUR,
  );
  state.filedFindings = filed;
  const spec = (label: Label) =>
    label === "adult"
      ? { cap: limits.adultIssueCap, open: limits.adultOpenLimit }
      : { cap: limits.issueCap, open: limits.openIssueLimit };
  // Issues written in this call are open too, before the tracker lists them.
  const admitted: Filed[] = [];
  const write: Candidate[] = [];
  const held: Candidate[] = [];
  const blockedRoles = new Set<string>();
  const heldTitles = new Set<string>();
  const seen = new Set(
    known.filter((i) => i.state === "open" && i.key).map((i) => i.key),
  );
  for (const c of [...(state.heldFindings ?? []), ...fresh]) {
    // A finding already held, written in this call or open in the tracker is not queued twice.
    const key = findingKey(c.finding.fingerprint);
    if (seen.has(key)) continue;
    seen.add(key);
    const role = norm(c.finding.fingerprint.role);
    const failed = (["toddler", "adult"] as Label[]).filter((label) => {
      const n = c.labels.filter((l) => l === label).length;
      if (!n) return false;
      const { cap, open } = spec(label);
      const used = filed.filter(
        (f) =>
          f.role === role && f.label === label && inWindow(cap, f, now, run),
      ).length;
      const opened =
        known.filter(
          (i) =>
            i.state === "open" &&
            i.key?.split("|")[0] === role &&
            (i.labels?.includes("adult") ?? false) === (label === "adult"),
        ).length +
        admitted.filter((f) => f.role === role && f.label === label).length;
      return !(used + n <= cap.count && opened + n <= open);
    });
    const fits = failed.length === 0;
    // A held finding keeps its place ahead of newer ones from the same role.
    // Only one that needs the same allowance waits: a held adult finding does not stop a toddler one.
    const behind = c.labels.some((l) => blockedRoles.has(`${role}/${l}`));
    // A dependent waits with a held blocker, so it is never written with a missing link.
    const onHeld = (c.finding.blockedBy ?? []).some((t) =>
      heldTitles.has(norm(t)),
    );
    if (fits && !behind && !onHeld) {
      write.push(c);
      for (const label of c.labels) {
        const entry = { role, label, at: now, run };
        filed.push(entry);
        admitted.push(entry);
      }
    } else {
      for (const label of failed) blockedRoles.add(`${role}/${label}`);
      held.push(c);
      heldTitles.add(norm(c.finding.title));
    }
  }
  state.heldFindings = held;
  return write;
}
