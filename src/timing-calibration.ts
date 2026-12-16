// Owns reading back the `estimated` lines and comparing them with the actual minutes. Leaves writing history to timing.ts.
import { existsSync, readFileSync } from "node:fs";
import type { TimingLine } from "./timing.ts";
import { finishedIssues } from "./timing-similar.ts";

export interface Calibration {
  // Issues with an `estimated` line.
  estimated: number;
  // Of those, the ones that landed, with the minutes their stages took.
  landed: {
    issue: number;
    median: number;
    band?: [number, number];
    actual: number;
  }[];
  // Landed issues whose estimate had a band and whose actual minutes fell inside it.
  within: number;
  // Landed issues whose estimate had a band.
  banded: number;
}

export function calibration(timingPath: string): Calibration {
  const out: Calibration = { estimated: 0, landed: [], within: 0, banded: 0 };
  if (!existsSync(timingPath)) return out;
  const estimates = new Map<
    number,
    { median: number; band?: [number, number] }
  >();
  for (const raw of readFileSync(timingPath, "utf8").split("\n")) {
    try {
      const line = JSON.parse(raw) as TimingLine;
      if (line.event !== "estimated" || line.issue === undefined) continue;
      if (typeof line.median !== "number") continue;
      const b = line.band;
      estimates.set(line.issue, {
        median: line.median,
        band:
          Array.isArray(b) &&
          typeof b[0] === "number" &&
          typeof b[1] === "number"
            ? [b[0], b[1]]
            : undefined,
      });
    } catch {
      /* A blank or torn line is skipped. */
    }
  }
  out.estimated = estimates.size;
  for (const f of finishedIssues(timingPath)) {
    const e = estimates.get(f.issue);
    if (!e) continue;
    out.landed.push({ issue: f.issue, ...e, actual: f.minutes });
    if (e.band) {
      out.banded++;
      if (f.minutes >= e.band[0] && f.minutes <= e.band[1]) out.within++;
    }
  }
  return out;
}

export function calibrationText(c: Calibration): string {
  return `Estimates: ${c.estimated} issues estimated, ${c.landed.length} landed; ${c.within} of ${c.banded} landed actual times within the band`;
}
