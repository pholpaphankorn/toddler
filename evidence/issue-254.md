# Issue 254: backtest and median fallback

## Status of the two results

- **Model on the real 63-issue history: not recorded.** This stage's sandbox
  has no `.sandcastle/logs/timing.jsonl` (the run history lives outside the
  worktree and is not readable here), so the real numbers could not be
  produced. Run it where the history exists; every run now prints one line:
  `backtest (model, N issues): within 2x X%, band covers Y%, standardised accuracy S (median M)`.
  Paste that line here.
- **Jev as scorer: waiting on an OpenRouter key under $1.** No key was given,
  so nothing was run and nothing is claimed. `backtest(finished, scorer)` takes
  any `Scorer`, so the Jev run needs only a `Scorer` that calls Jev.

## What was checked

`tests/timing-backtest.test.ts`, on a synthetic 40-issue history where minutes
grow with complexity plus noise: the model scorer scores more than 25 issues,
within-2x and coverage lie in 0..1, and Standardised Accuracy is above 0. A
deliberately wild scorer runs through the same backtest unchanged, scores
below 0, and the median of past issues is chosen over it. These are fixture
results, not the real history.

## Review follow-ups

- The model scorer now takes the same pooled history and parallel label as the
  live estimate (`modelScorer(pooled, parallelLabel)`).
- With nothing tested (4 or fewer finished issues) or no model estimate, the
  model's answer (or none, so the similar estimate shows) stands. The median
  replaces it only when a backtest ran and the model did not beat it.
- The backtest is cached per (finished count, pooled sizes, label), so it
  refits only when an issue finishes.
- Flaky test: `tests/cli/doctor-parent-control.test.ts` timed out its child
  process at 15 s under load; the limit is now 90 s.
