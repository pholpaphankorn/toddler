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
