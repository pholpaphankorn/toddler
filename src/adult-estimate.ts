// Owns estimating adult issues in person time, apart from agent minutes. Leaves recording active time to adults.ts and the agent estimates to timing-model.ts.
import { existsSync, readFileSync } from "node:fs";
import { percentile } from "./timing-model.ts";

// Closed adult issues needed before a person-time estimate is shown.
export const MIN_ADULT = 10;

export interface AdultEstimate {
  issue: number;
  // Open issues this one blocks.
  blocks: number[];
  // Person minutes (median of past adult issues); absent while it waits on a person.
  minutes?: number;
}

// Active minutes of each closed adult issue, read only from the `closed` lines the adult log wrote.
export function adultMinutes(timingPath: string): number[] {
  if (!existsSync(timingPath)) return [];
  const out = new Map<number, number>();
  for (const text of readFileSync(timingPath, "utf8").split("\n")) {
    try {
      const line = JSON.parse(text);
      if (line.event === "closed" && typeof line.activeMs === "number")
        out.set(line.issue, line.activeMs / 60_000);
    } catch {
      /* A blank or torn line is skipped. */
    }
  }
  return [...out.values()];
}

export function estimateAdults(
  adults: number[],
  // Per open issue, the issues it waits for.
  blockedBy: Map<number, number[]>,
  history: number[],
): AdultEstimate[] {
  const minutes =
    history.length >= MIN_ADULT ? percentile(history, 0.5) : undefined;
  return adults.map((issue) => ({
    issue,
    blocks: [...blockedBy]
      .filter(([, by]) => by.includes(issue))
      .map(([blocked]) => blocked)
      .sort((a, b) => a - b),
    ...(minutes === undefined ? {} : { minutes: Math.round(minutes) }),
  }));
}

export function adultLines(estimates: AdultEstimate[]): string[] {
  return estimates.map(
    (e) =>
      `  #${e.issue}: ` +
      (e.minutes === undefined
        ? "waits on a person"
        : `about ${e.minutes} min of person time`) +
      `; blocks ${e.blocks.length ? e.blocks.map((n) => `#${n}`).join(", ") : "nothing"}`,
  );
}
