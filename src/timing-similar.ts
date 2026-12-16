// Owns finding the finished issues most alike a new issue by word overlap, and the similar-issue estimate built from them. Leaves recording history to timing.ts and scoring by an agent to later code.
import { existsSync, readFileSync } from "node:fs";
import type { TimingLine } from "./timing.ts";

export const SHORTLIST_SIZE = 30;
export const NEIGHBOURS = 5;

// A finished issue: its text and the minutes its stages took.
export interface Finished {
  issue: number;
  text: string;
  minutes: number;
}

export interface Neighbour {
  issue: number;
  overlap: number;
  minutes: number;
}

export interface SimilarEstimate {
  // The exponential of the mean log minutes of the neighbours, in minutes.
  minutes: number;
  // The issues the estimate is based on, closest first.
  basedOn: Neighbour[];
}

export interface Similar {
  // Up to 30 finished issues, closest first.
  shortlist: Neighbour[];
  // Absent when no finished issue shares a word with the new issue.
  estimate?: SimilarEstimate;
}

// The distinct lowercase words of a text, three letters or longer.
function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
}

// Shared words over all words either text has (0 to 1).
function overlap(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  const total = a.size + b.size - shared;
  return total === 0 ? 0 : shared / total;
}

// Issues that landed, with the text they were picked with and the minutes of their stages.
export function finishedIssues(timingPath: string): Finished[] {
  if (!existsSync(timingPath)) return [];
  const text = new Map<number, string>();
  const landed = new Set<number>();
  const open = new Map<number, number[]>();
  const minutes = new Map<number, number>();
  for (const raw of readFileSync(timingPath, "utf8").split("\n")) {
    let line: TimingLine;
    try {
      line = JSON.parse(raw) as TimingLine;
    } catch {
      continue; // A blank or torn line is skipped.
    }
    const issue = line.issue;
    if (issue === undefined) continue;
    if (line.event === "picked" && typeof line.issueText === "string")
      text.set(issue, line.issueText);
    else if (line.event === "landed") landed.add(issue);
    else if (line.event === "stage-start")
      open.set(issue, [...(open.get(issue) ?? []), line.at]);
    else if (line.event === "stage-end") {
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
    }));
}

// The 30 finished issues closest to `text` by word overlap, and the average of the log minutes of the 5 closest that share a word with it.
export function similarIssues(
  text: string,
  finished: Finished[],
  self?: number,
): Similar {
  const mine = words(text);
  const shortlist = finished
    .filter((f) => f.issue !== self)
    .map((f) => ({
      issue: f.issue,
      overlap: overlap(mine, words(f.text)),
      minutes: f.minutes,
    }))
    .sort((a, b) => b.overlap - a.overlap || a.issue - b.issue)
    .slice(0, SHORTLIST_SIZE);
  const basedOn = shortlist.slice(0, NEIGHBOURS).filter((n) => n.overlap > 0);
  if (basedOn.length === 0) return { shortlist };
  const mean =
    basedOn.reduce((sum, n) => sum + Math.log(n.minutes), 0) / basedOn.length;
  return { shortlist, estimate: { minutes: Math.exp(mean), basedOn } };
}
