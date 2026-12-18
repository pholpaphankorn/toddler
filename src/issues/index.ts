// Owns the Issue shape, labels and readiness; leaves fetching issues to the tracker and ordering them to rankers.
import { type Defaults } from "../config/index.ts";

export interface Issue {
  number: number;
  title: string;
  body?: string | null;
  labels: string[];
  // Who it is assigned to, when the tracker says.
  assignees?: string[];
  // The queue position a plan last recorded, when the tracker holds one.
  priority?: number;
}
export function labels(issue: Issue): string[] {
  return issue.labels;
}
export function ready(issue: Issue, config: Defaults): boolean {
  return !labels(issue).some(
    (label) =>
      config.blockedLabels.includes(label) || label === config.adultLabel,
  );
}

// Planned issues first, by recorded queue position; the rest by number. Trackers return issues in this order so selection follows an approved plan.
export function byPriority(a: Issue, b: Issue): number {
  const rank = (i: Issue) => i.priority ?? Infinity;
  return (
    (rank(a) === rank(b) ? 0 : rank(a) < rank(b) ? -1 : 1) ||
    a.number - b.number
  );
}

// The queue position a forge records as a `priority:<n>` label, when there is one.
export function priorityOf(labels: string[]): number | undefined {
  const found = labels
    .map((l) => /^priority:(\d+)$/.exec(l)?.[1])
    .find((n) => n !== undefined);
  return found === undefined ? undefined : Number(found);
}
