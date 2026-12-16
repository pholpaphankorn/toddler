// Owns checking an estimator against the finished issues with a walk-forward backtest, and falling back to the median of past issues when it does not beat that median. Leaves making the estimate to timing-model.ts.
import { estimate, percentile, type Estimate } from "./timing-model.ts";
import type { Finished } from "./timing-similar.ts";

// The first issue scored has this many earlier ones to learn from.
const MIN_HISTORY = 3;

// Anything that estimates one finished issue from the issues before it. The model, the agent, or another scorer all fit here.
export interface Scorer {
  name: string;
  estimate(
    target: Finished,
    earlier: Finished[],
  ): Estimate | undefined | Promise<Estimate | undefined>;
}

export interface Backtest {
  scorer: string;
  // Issues the scorer gave an estimate for.
  scored: number;
  // Share of estimates within half to double the actual time (0 to 1).
  within2x: number;
  // Share of bands that hold the actual time.
  coverage: number;
  // 1 - mean error / mean error of guessing a random past issue's time. Above 0 beats random guessing.
  standardisedAccuracy: number;
  // The same score for always guessing the median of past issues.
  medianAccuracy: number;
  // False when the median of past issues was as close or closer.
  beatsMedian: boolean;
}

const median = (v: number[]) => percentile(v, 0.5);
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;

// The model as a scorer, reading the inputs from each issue's saved rubric. Takes the same pooled history and parallel label as the live estimate, so the backtest checks the estimator that is shown.
export const modelScorer = (
  pooled: Finished[][] = [],
  parallelLabel?: string,
): Scorer => ({
  name: "model",
  estimate(f, earlier) {
    const r = f.rubric;
    return estimate(
      {
        text: f.text,
        taskType: r?.taskType ?? "",
        complexity: r?.complexity ?? 3,
        expectedLines: r?.expectedLines ?? 0,
        openQuestions: r?.openQuestions ?? 0,
        labels: f.labels ?? [],
        provider: f.provider ?? "",
      },
      earlier,
      pooled,
      parallelLabel,
      undefined,
      r?.picks,
    );
  },
});

// The backtest only changes when an issue finishes (or the pooled history or label does), so keep the last result.
let last: { key: string; result: Promise<Backtest> } | undefined;
export function cachedBacktest(
  finished: Finished[],
  pooled: Finished[][],
  parallelLabel?: string,
): Promise<Backtest> {
  const key = JSON.stringify([
    finished.length,
    pooled.map((p) => p.length),
    parallelLabel,
  ]);
  if (last?.key !== key)
    last = {
      key,
      result: backtest(finished, modelScorer(pooled, parallelLabel)),
    };
  return last.result;
}

// Walks the finished issues in order; each is estimated from only the ones before it.
export async function backtest(
  finished: Finished[],
  scorer: Scorer,
): Promise<Backtest> {
  const own: number[] = [];
  const base: number[] = [];
  const random: number[] = [];
  let within = 0;
  let covered = 0;
  for (let k = MIN_HISTORY; k < finished.length; k++) {
    const earlier = finished.slice(0, k);
    const actual = finished[k].minutes;
    const e = await scorer.estimate(finished[k], earlier);
    if (!e) continue;
    const past = earlier.map((f) => f.minutes);
    if (e.median >= actual / 2 && e.median <= actual * 2) within++;
    if (actual >= e.band[0] && actual <= e.band[1]) covered++;
    own.push(Math.abs(e.median - actual));
    base.push(Math.abs(median(past) - actual));
    random.push(mean(past.map((m) => Math.abs(m - actual))));
  }
  const n = own.length;
  const sa = (errors: number[]) =>
    n === 0 || mean(random) === 0 ? 0 : 1 - mean(errors) / mean(random);
  const standardisedAccuracy = sa(own);
  const medianAccuracy = sa(base);
  return {
    scorer: scorer.name,
    scored: n,
    within2x: n ? within / n : 0,
    coverage: n ? covered / n : 0,
    standardisedAccuracy,
    medianAccuracy,
    beatsMedian: n > 0 && standardisedAccuracy > medianAccuracy,
  };
}

// The estimate to show: the model's when the backtest says it beats the median of past issues, else that median.
export function chooseEstimate(
  model: Estimate | undefined,
  finished: Finished[],
  result: Backtest,
): Estimate | undefined {
  // No model estimate, or nothing tested: the caller's own estimate stands.
  if (!model || result.scored === 0 || result.beatsMedian) return model;
  if (finished.length === 0) return model;
  const past = finished.map((f) => f.minutes);
  return {
    median: median(past),
    band: [percentile(past, 0.15), percentile(past, 0.85)],
    basis: "median",
    lowConfidence: past.length < 10,
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

// One line for the run output.
export function backtestText(b: Backtest): string {
  return `backtest (${b.scorer}, ${b.scored} issues): within 2x ${pct(b.within2x)}, band covers ${pct(b.coverage)}, standardised accuracy ${b.standardisedAccuracy.toFixed(2)} (median ${b.medianAccuracy.toFixed(2)})${b.scored === 0 || b.beatsMedian ? "" : "; no model beats the median of past issues"}`;
}
