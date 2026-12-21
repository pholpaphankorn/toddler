// Owns the record of when issues were picked, stages ran, waits happened and landing happened. Leaves deciding when to do any of it to other files.
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
} from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Bump when a field changes meaning, so a reader can tell old lines from new.
export const TIMING_SCHEMA = 1;

// The version of toddler writing the history.
export function toddlerVersion(): string {
  try {
    return (
      JSON.parse(
        readFileSync(
          fileURLToPath(new URL("../../../package.json", import.meta.url)),
          "utf8",
        ),
      ).version ?? "unversioned"
    );
  } catch {
    return "unversioned";
  }
}

// One line of the timing history: what happened to an issue, and when (UTC milliseconds).
export interface TimingLine {
  event: string;
  // Absent on a line about the run itself.
  issue?: number;
  at: number;
  // Schema version of the line.
  v: number;
  [field: string]: unknown;
}

// Appends one JSON line per event to a file kept out of git and out of cleanup.
// A failure to write is logged and never reaches the run.
export class Timing {
  readonly path: string;
  private now: () => number;
  private picked = new Set<number>();
  constructor(path: string, now: () => number = Date.now) {
    this.path = path;
    this.now = now;
  }
  // A field `at` overrides the time, for an event found in history.
  record(event: string, issue?: number, fields: Record<string, unknown> = {}) {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      let separator = "";
      if (existsSync(this.path)) {
        const fd = openSync(this.path, "r");
        try {
          const size = fstatSync(fd).size;
          if (size) {
            const last = Buffer.alloc(1);
            readSync(fd, last, 0, 1, size - 1);
            if (last[0] !== 10) separator = "\n";
          }
        } finally {
          closeSync(fd);
        }
      }
      appendFileSync(
        this.path,
        `${separator}${JSON.stringify({ v: TIMING_SCHEMA, event, issue, at: this.now(), ...fields })}\n`,
      );
    } catch (error) {
      console.error(
        `[timing] could not write ${event} for ${issue === undefined ? "the run" : `#${issue}`}: ${(error as Error).message}`,
      );
    }
  }
  // `picked` once per issue per run.
  pick(issue: number, fields: Record<string, unknown> = {}) {
    if (this.picked.has(issue)) return;
    this.picked.add(issue);
    this.record("picked", issue, fields);
  }
  // Records `<kind>-start` now and returns the function that records `<kind>-end` once, with more fields (a result).
  span(kind: string, issue?: number, fields: Record<string, unknown> = {}) {
    this.record(`${kind}-start`, issue, fields);
    let open = true;
    return (more: Record<string, unknown> = {}) => {
      if (!open) return;
      open = false;
      this.record(`${kind}-end`, issue, { ...fields, ...more });
    };
  }
  // Per adult issue, when the history already holds opened, claimed and closed.
  adultEvents(): Map<number, Map<string, number>> {
    const seen = new Map<number, Map<string, number>>();
    try {
      if (!existsSync(this.path)) return seen;
      for (const text of readFileSync(this.path, "utf8").split("\n")) {
        try {
          const line = JSON.parse(text) as TimingLine;
          if (
            line.issue !== undefined &&
            ["opened", "claimed", "closed"].includes(line.event)
          )
            seen.set(
              line.issue,
              (seen.get(line.issue) ?? new Map()).set(line.event, line.at),
            );
        } catch {
          /* A blank or torn line is skipped. */
        }
      }
    } catch (error) {
      console.error(
        `[timing] could not read ${this.path}: ${(error as Error).message}`,
      );
    }
    return seen;
  }
}
