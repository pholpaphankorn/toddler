// Owns finding the finished issues most alike a new issue by word overlap, and the similar-issue estimate built from them. Leaves recording history to history.ts and scoring by an agent to later code.
import { existsSync, readFileSync } from "node:fs";
import type { TimingLine } from "./history.ts";

export const SHORTLIST_SIZE = 30;
export const NEIGHBOURS = 5;

// A finished issue: its text and the minutes its stages took.
export interface Finished {
  issue: number;
  text: string;
  minutes: number;
  added?: number;
  removed?: number;
  specText?: string;
  changedFiles?: string[];
  complexity?: number;
  // The agent's rubric answers, when the issue was scored.
  rubric?: Rubric;
  labels?: string[];
  // The provider that ran its first stage.
  provider?: string;
}

export interface Rubric {
  taskType: string;
  complexity: number;
  expectedLines: number;
  openQuestions: number;
  // The agent's similar picks, best first.
  picks: number[];
}

export interface Neighbour {
  issue: number;
  overlap: number;
  minutes: number;
}

export interface SimilarEstimate {
  // The exponential of the mean log minutes of the neighbours, in minutes.
  minutes: number;
  // Word-overlap neighbours followed by the agent's picks; an issue may appear twice.
  basedOn: Neighbour[];
}

export interface Similar {
  // Up to 30 finished issues, closest first.
  shortlist: Neighbour[];
  // Absent when no finished issue shares a word with the new issue.
  estimate?: SimilarEstimate;
}

// The lowercase words of a text, three letters or longer, with how often each occurs.
function counts(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const w of text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])
    out.set(w, (out.get(w) ?? 0) + 1);
  return out;
}

type Vector = Map<string, number>;

// TF-IDF weights: a word in every text weighs nothing, a rare word weighs most.
function weigh(tf: Map<string, number>, idf: Map<string, number>): Vector {
  const out: Vector = new Map();
  for (const [w, n] of tf) {
    const weight = n * (idf.get(w) ?? 0);
    if (weight > 0) out.set(w, weight);
  }
  return out;
}

// Cosine of two weighted vectors (0 to 1).
function cosine(a: Vector, b: Vector): number {
  let dot = 0;
  for (const [w, x] of a) dot += x * (b.get(w) ?? 0);
  const norm = (v: Vector) =>
    Math.sqrt([...v.values()].reduce((s, x) => s + x * x, 0));
  const d = norm(a) * norm(b);
  return d === 0 ? 0 : dot / d;
}

// The rubric fields of a saved score, or undefined when any is missing or out of range.
function rubricOf(score: unknown): Rubric | undefined {
  if (typeof score !== "object" || score === null) return;
  const s = score as Record<string, unknown>;
  const { complexity, expectedLines, openQuestions, taskType, similar } = s;
  if (
    typeof complexity !== "number" ||
    complexity < 1 ||
    complexity > 5 ||
    typeof expectedLines !== "number" ||
    !(expectedLines >= 0) ||
    typeof openQuestions !== "number" ||
    !(openQuestions >= 0) ||
    typeof taskType !== "string"
  )
    return;
  const picks = (Array.isArray(similar) ? similar : [])
    .filter(
      (x): x is { issue: number; score: number } =>
        typeof x?.issue === "number" && typeof x?.score === "number",
    )
    .sort((a, b) => b.score - a.score)
    .map((x) => x.issue);
  return { complexity, expectedLines, openQuestions, taskType, picks };
}

// Issues that landed, with the text they were picked with and the minutes of their stages.
export function finishedIssues(timingPath: string): Finished[] {
  if (!existsSync(timingPath)) return [];
  const text = new Map<number, string>();
  const landed = new Set<number>();
  const open = new Map<number, number[]>();
  const minutes = new Map<number, number>();
  const specs = new Map<number, string>();
  const files = new Map<number, string[]>();
  const sizes = new Map<number, { added: number; removed: number }>();
  const rubrics = new Map<number, Rubric>();
  const labels = new Map<number, string[]>();
  const providers = new Map<number, string>();
  for (const raw of readFileSync(timingPath, "utf8").split("\n")) {
    let line: TimingLine;
    try {
      line = JSON.parse(raw) as TimingLine;
    } catch {
      continue; // A blank or torn line is skipped.
    }
    const issue = line.issue;
    if (issue === undefined) continue;
    if (line.event === "picked" && typeof line.issueText === "string") {
      text.set(issue, line.issueText);
      if (typeof line.specText === "string") specs.set(issue, line.specText);
      if (Array.isArray(line.labels))
        labels.set(
          issue,
          line.labels.filter((l): l is string => typeof l === "string"),
        );
    } else if (line.event === "landed") {
      landed.add(issue);
      if (typeof line.added === "number" && typeof line.removed === "number")
        sizes.set(issue, { added: line.added, removed: line.removed });
      if (Array.isArray(line.changedFiles))
        files.set(
          issue,
          line.changedFiles.filter((f): f is string => typeof f === "string"),
        );
    } else if (line.event === "scored") {
      const r = rubricOf(line.score);
      if (r) rubrics.set(issue, r);
    } else if (line.event === "stage-start") {
      open.set(issue, [...(open.get(issue) ?? []), line.at]);
      if (typeof line.provider === "string" && !providers.has(issue))
        providers.set(issue, line.provider);
    } else if (line.event === "stage-end") {
      const start = open.get(issue)?.pop();
      if (start !== undefined)
        minutes.set(
          issue,
          (minutes.get(issue) ?? 0) + Math.max(0, line.at - start) / 60000,
        );
    }
  }
  return [...landed]
    .filter((issue) => text.has(issue) && (minutes.get(issue) ?? 0) > 0)
    .sort((a, b) => a - b)
    .map((issue) => ({
      issue,
      text: text.get(issue)!,
      minutes: minutes.get(issue)!,
      ...sizes.get(issue),
      specText: specs.get(issue),
      changedFiles: files.get(issue),
      complexity: rubrics.get(issue)?.complexity,
      rubric: rubrics.get(issue),
      labels: labels.get(issue),
      provider: providers.get(issue),
    }));
}

// The 30 finished issues closest to `text` by word overlap, and the average of the log minutes of the 5 closest that share a word with it.
export function similarIssues(
  text: string,
  finished: Finished[],
  self?: number,
  agentPicks: number[] = [],
): Similar {
  const candidates = finished.filter((f) => f.issue !== self);
  const tfs = candidates.map((f) => counts(f.text));
  const mineTf = counts(text);
  // Document frequency over the finished texts and the new one.
  const df = new Map<string, number>();
  for (const tf of [...tfs, mineTf])
    for (const w of tf.keys()) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = new Map<string, number>();
  for (const [w, n] of df) idf.set(w, Math.log((tfs.length + 1) / n));
  const mine = weigh(mineTf, idf);
  const ranked = candidates
    .map((f, i) => ({
      issue: f.issue,
      overlap: cosine(mine, weigh(tfs[i], idf)),
      minutes: f.minutes,
    }))
    .sort((a, b) => b.overlap - a.overlap || a.issue - b.issue);
  const shortlist = ranked.slice(0, SHORTLIST_SIZE);
  const basedOn = shortlist.slice(0, NEIGHBOURS).filter((n) => n.overlap > 0);
  const agent = agentPicks.slice(0, 3).flatMap((issue) => {
    const found = ranked.find((n) => n.issue === issue);
    return found ? [found] : [];
  });
  const combined = [...basedOn, ...agent];
  if (combined.length === 0) return { shortlist };
  const mean =
    combined.reduce((sum, n) => sum + Math.log(n.minutes), 0) / combined.length;
  return {
    shortlist,
    estimate: { minutes: Math.exp(mean), basedOn: combined },
  };
}
