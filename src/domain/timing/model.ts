// Owns turning the similar-issue estimate into a median and a band in minutes with a ridge regression on log minutes, and the pooled history of other projects it borrows from. Leaves finding similar issues to similar.ts and scoring to score.ts.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { machineDir } from "../../infrastructure/utils/index.ts";
import { providerAdapters } from "../../adapters/providers/index.ts";
import type { Provider } from "../config/index.ts";
import { finishedIssues, similarIssues, type Finished } from "./similar.ts";

// Below this many finished issues the estimate borrows from other projects.
export const MIN_OWN = 10;
const RIDGE = 1;
const MIN_FIT = 4;

// What the regression reads about an issue.
export interface Inputs {
  text: string;
  taskType: string;
  complexity: number;
  expectedLines: number;
  openQuestions: number;
  labels: string[];
  provider: string;
}

export interface Estimate {
  // Minutes.
  median: number;
  // The 15th and 85th percentile, in minutes.
  band: [number, number];
  basis: "similar" | "ridge" | "pooled" | "median";
  lowConfidence: boolean;
}

const TASK_TYPES = ["docs", "chore", "test", "fix", "refactor", "feature"];

// The provider's one regression input, as its adapter states it; no provider or none gives 0.
function providerFeature(provider: string | undefined): number {
  return provider !== undefined && Object.hasOwn(providerAdapters, provider)
    ? providerAdapters[provider as Provider].timingFeature
    : 0;
}

// Lines starting a checkbox: the acceptance criteria.
export function criteriaCount(text: string): number {
  return (text.match(/^\s*[-*]\s*\[[ xX]\]/gm) ?? []).length;
}

// The eight regression inputs, the first being the similar-issue estimate in log minutes.
export function features(
  similarLog: number,
  i: Inputs,
  parallelLabel = "parallel-safe",
): number[] {
  return [
    similarLog,
    i.complexity,
    Math.log1p(i.expectedLines),
    i.openQuestions,
    Math.max(0, TASK_TYPES.indexOf(i.taskType)),
    criteriaCount(i.text),
    i.labels.includes(parallelLabel) ? 1 : 0,
    providerFeature(i.provider),
  ];
}

// Solves A x = b by Gaussian elimination with partial pivoting.
function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, r) => [...row, b[r]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++)
      if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = c + 1; r < n; r++) {
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = m[r][n];
    for (let k = r + 1; k < n; k++) s -= m[r][k] * x[k];
    x[r] = s / m[r][r];
  }
  return x;
}

// Ridge on standardised inputs with an unpenalised intercept; returns the predictor.
export function ridge(xs: number[][], ys: number[]): (x: number[]) => number {
  const n = xs.length;
  const d = xs[0].length;
  const mean = Array.from(
    { length: d },
    (_, j) => xs.reduce((s, x) => s + x[j], 0) / n,
  );
  const sd = Array.from(
    { length: d },
    (_, j) =>
      Math.sqrt(xs.reduce((s, x) => s + (x[j] - mean[j]) ** 2, 0) / n) || 1,
  );
  const my = ys.reduce((s, y) => s + y, 0) / n;
  const z = xs.map((x) => x.map((v, j) => (v - mean[j]) / sd[j]));
  const a = Array.from({ length: d }, (_, j) =>
    Array.from({ length: d }, (_, k) => {
      let s = j === k ? RIDGE : 0;
      for (const row of z) s += row[j] * row[k];
      return s;
    }),
  );
  const b = Array.from({ length: d }, (_, j) =>
    z.reduce((s, row, i) => s + row[j] * (ys[i] - my), 0),
  );
  const w = solve(a, b);
  return (x) =>
    my + x.reduce((s, v, j) => s + w[j] * ((v - mean[j]) / sd[j]), 0);
}

// Linear-interpolated percentile (q in 0..1) of numbers.
export function percentile(values: number[], q: number): number {
  const v = [...values].sort((a, b) => a - b);
  const pos = (v.length - 1) * q;
  const lo = Math.floor(pos);
  return v[lo] + (v[Math.ceil(pos)] - v[lo]) * (pos - lo);
}

interface Row {
  x: number[];
  similar: number;
  y: number;
}

// One training row per scored finished issue: its inputs, with the similar estimate taken from the other issues only.
export function trainingRows(finished: Finished[], parallelLabel?: string) {
  const rows: Row[] = [];
  const fallback = (self: number) => {
    const others = finished.filter((f) => f.issue !== self);
    return others.length
      ? others.reduce((s, f) => s + Math.log(f.minutes), 0) / others.length
      : undefined;
  };
  for (const f of finished) {
    const r = f.rubric;
    if (!r) continue;
    const est = similarIssues(f.text, finished, f.issue, r.picks).estimate;
    const similar = est ? Math.log(est.minutes) : fallback(f.issue);
    if (similar === undefined) continue;
    rows.push({
      x: features(
        similar,
        {
          text: f.text,
          taskType: r.taskType,
          complexity: r.complexity,
          expectedLines: r.expectedLines,
          openQuestions: r.openQuestions,
          labels: f.labels ?? [],
          provider: f.provider ?? "",
        },
        parallelLabel,
      ),
      similar,
      y: Math.log(f.minutes),
    });
  }
  return rows;
}

interface Fit {
  predict: (x: number[]) => number;
  // Share of the blend given to the ridge model.
  weight: number;
  // Leave-one-out residuals of the blend, in log minutes.
  residuals: number[];
}

// Fits the ridge model, blends it with the similar estimate by leave-one-out error, and keeps the blend's leave-one-out residuals.
export function fit(rows: Row[]): Fit | undefined {
  if (rows.length < MIN_FIT) return;
  const model: number[] = [];
  const sim: number[] = [];
  rows.forEach((row, i) => {
    const rest = rows.filter((_, j) => j !== i);
    const p = ridge(
      rest.map((r) => r.x),
      rest.map((r) => r.y),
    );
    model.push(row.y - p(row.x));
    sim.push(row.y - row.similar);
  });
  const mse = (e: number[]) => e.reduce((s, v) => s + v * v, 0) / e.length;
  const [mm, ms] = [mse(model), mse(sim)];
  const weight = mm + ms === 0 ? 0.5 : ms / (mm + ms);
  const predictor = ridge(
    rows.map((r) => r.x),
    rows.map((r) => r.y),
  );
  return {
    weight,
    residuals: model.map((e, i) => weight * e + (1 - weight) * sim[i]),
    predict: (x) => weight * predictor(x) + (1 - weight) * x[0],
  };
}

// The median and 15th to 85th percentile band in minutes for a log-minutes centre and leave-one-out residuals.
function around(
  centre: number,
  residuals: number[],
): [number, [number, number]] {
  const lo = residuals.length ? percentile(residuals, 0.15) : -Math.LN2;
  const hi = residuals.length ? percentile(residuals, 0.85) : Math.LN2;
  return [Math.exp(centre), [Math.exp(centre + lo), Math.exp(centre + hi)]];
}

// The estimate for a new issue. `own` is this project's finished issues, `pooled` one list per other project.
export function estimate(
  input: Inputs,
  own: Finished[],
  pooled: Finished[][] = [],
  parallelLabel?: string,
  self?: number,
  picks: number[] = [],
): Estimate | undefined {
  const finished = own.filter((f) => f.issue !== self);
  const n = finished.length;
  const sim = similarIssues(input.text, finished, self, picks).estimate;
  const ownLog = sim ? Math.log(sim.minutes) : undefined;
  const meanLog = (list: Finished[]) =>
    list.reduce((s, f) => s + Math.log(f.minutes), 0) / list.length;
  const predictWith = (f: Fit | undefined, similarLog: number | undefined) =>
    f && similarLog !== undefined
      ? f.predict(features(similarLog, input, parallelLabel))
      : undefined;

  if (n >= MIN_OWN) {
    const f = fit(trainingRows(finished, parallelLabel));
    const centre = predictWith(f, ownLog ?? meanLog(finished));
    if (f && centre !== undefined) {
      const [median, band] = around(centre, f.residuals);
      return { median, band, basis: "ridge", lowConfidence: false };
    }
    if (ownLog === undefined) return;
    const [median, band] = around(ownLog, []);
    return { median, band, basis: "similar", lowConfidence: false };
  }

  // Few finished issues: shrink the project's own estimate toward the pooled one.
  const other = pooled.flat();
  const pooledFit = fit(pooled.flatMap((p) => trainingRows(p, parallelLabel)));
  const pooledCentre = predictWith(
    pooledFit,
    ownLog ?? (other.length ? meanLog(other) : undefined),
  );
  if (pooledFit && pooledCentre !== undefined) {
    const w = n / (n + MIN_OWN);
    const centre =
      ownLog === undefined ? pooledCentre : w * ownLog + (1 - w) * pooledCentre;
    const [median, band] = around(centre, pooledFit.residuals);
    return { median, band, basis: "pooled", lowConfidence: true };
  }
  if (ownLog === undefined) return;
  const [median, band] = around(ownLog, []);
  return { median, band, basis: "similar", lowConfidence: true };
}

// Registered projects: the timing files of every toddler project this computer runs.
const registryFile = (dir: string) => join(dir, "projects.json");

function readRegistry(dir: string): string[] {
  try {
    const v = JSON.parse(readFileSync(registryFile(dir), "utf8"));
    return Array.isArray(v) ? v.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

// Records this project's timing file so other projects can borrow from it.
export function registerProject(timingPath: string, dir = machineDir()) {
  try {
    const path = resolve(timingPath);
    const known = readRegistry(dir);
    if (known.includes(path)) return;
    mkdirSync(dirname(registryFile(dir)), { recursive: true });
    const tmp = `${registryFile(dir)}.${process.pid}`;
    writeFileSync(tmp, JSON.stringify([...known, path]));
    renameSync(tmp, registryFile(dir));
  } catch {
    /* Pooling is optional. */
  }
}

// The finished issues of each other registered project, one list per project. Never this project, never an unregistered one.
export function pooledHistory(
  timingPath: string,
  dir = machineDir(),
): Finished[][] {
  const mine = resolve(timingPath);
  return readRegistry(dir)
    .filter((p) => p !== mine && existsSync(p))
    .map((p) => {
      try {
        return finishedIssues(p);
      } catch {
        return [];
      }
    })
    .filter((f) => f.length > 0);
}
