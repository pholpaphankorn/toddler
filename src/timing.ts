import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

// One line of the timing history: what happened to an issue, and when (UTC milliseconds).
export interface TimingLine {
  event: string;
  issue: number;
  at: number;
  [field: string]: unknown;
}

// Appends one JSON line per event to a file kept out of git and out of cleanup.
// A failure to write is logged and never reaches the run.
export class Timing {
  private path: string;
  private now: () => number;
  private picked = new Set<number>();
  constructor(path: string, now: () => number = Date.now) {
    this.path = path;
    this.now = now;
  }
  record(event: string, issue: number, fields: Record<string, unknown> = {}) {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(
        this.path,
        `${JSON.stringify({ event, issue, at: this.now(), ...fields })}\n`,
      );
    } catch (error) {
      console.error(
        `[timing] could not write ${event} for #${issue}: ${(error as Error).message}`,
      );
    }
  }
  // `picked` once per issue per run.
  pick(issue: number) {
    if (this.picked.has(issue)) return;
    this.picked.add(issue);
    this.record("picked", issue);
  }
  // Records `<kind>-start` now and returns the function that records `<kind>-end` once.
  span(kind: string, issue: number, fields: Record<string, unknown> = {}) {
    this.record(`${kind}-start`, issue, fields);
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      this.record(`${kind}-end`, issue, fields);
    };
  }
  // Adult issues opened and not yet closed in the history.
  openAdults(): Set<number> {
    const open = new Set<number>();
    try {
      if (!existsSync(this.path)) return open;
      for (const text of readFileSync(this.path, "utf8").split("\n")) {
        try {
          const line = JSON.parse(text) as TimingLine;
          if (line.event === "opened") open.add(line.issue);
          if (line.event === "closed") open.delete(line.issue);
        } catch {
          /* A blank or torn line is skipped. */
        }
      }
    } catch (error) {
      console.error(
        `[timing] could not read ${this.path}: ${(error as Error).message}`,
      );
    }
    return open;
  }
}
