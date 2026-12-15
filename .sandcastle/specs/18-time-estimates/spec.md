# Time estimates

## Problem Statement

toddler runs unattended overnight, but nobody can say how long the queue will take. A person who writes issues in the day has no idea whether tonight's queue finishes before they wake, or which issue will take the longest. `toddler plan` shows what starts next, but not how long any of it will take.

Time records are being kept (spec 14, issue 191, with its outcome fields from issue 193), so toddler is starting to build a history of how long its own issues took. Nothing reads that history yet. The estimate has to come from it: guesses from a language model alone have been shown, in published studies, to do worse than the plain median of past issues.

## Solution

toddler estimates each issue from its own finished issues. For a new issue, an agent reads the issue once, picks the most similar finished issues and answers a short rubric about complexity and size. A small statistical model fitted on toddler's own history turns that into minutes: a median and an 85th-percentile time, with a band and what the estimate rests on.

When toddler has too few similar finished issues, a read-only agent searches GitHub for comparable merged pull requests. toddler takes their size, never their time, and converts size into minutes with its own fit.

`toddler plan` shows the estimates and a simulated night: how long the queue takes at the median and at the 85th percentile. `toddler plan --json` gives the same data for scripts, including the planning role that reads estimates later.

The estimator ships inside toddler, in its own folder in the readable layout. Every run checks the estimator against the history it has, and shows the plain median of past issues whenever the model does not beat it.

## User Stories

1. As a person who writes issues in the day, I want `toddler plan` to show an estimated time for each issue, so that I know how long each one is likely to take.
2. As a person who leaves toddler running overnight, I want `toddler plan` to show when tonight's queue is likely to finish, so that I know whether it is done before I wake.
3. As a person reading an estimate, I want to see its median, its 85th-percentile time and the finished issues it is based on, so that I can judge how far to trust it.
4. As a person reading an estimate, I want to see a low-confidence mark when toddler has few finished issues, so that I don't rely on a number built from almost no history.
5. As a person whose issue has no similar finished issue, I want toddler to look for comparable open-source changes on GitHub, so that the estimate still has a basis.
6. As a person whose history is not yet recorded, I want toddler to read its old stage logs and git history once, so that the estimator starts with the issues that already ran.
7. As a person running toddler on a project with little history, I want the estimate to borrow from other toddler projects on this computer, so that it is useful before my own history builds up.
8. As the planning role, I want `toddler plan --json` to give each issue's estimate and the night's forecast in one stable shape, so that I can order work by time.
9. As a person checking the estimator, I want each run to report how often its estimates fell within twice the actual time and how often the band covered it, so that I can see whether it works on this project.
10. As a person whose estimator does no better than the median, I want toddler to show the median and say so, so that a weak model never looks better than it is.
11. As a person reviewing how well estimates held up, I want each estimate written into the timing history when the issue is picked, so that the estimate can later be compared with the actual time.
12. As a person whose agent scoring fails or times out, I want the estimate to fall back to the history alone, so that `toddler plan` still shows a time.
13. As a person whose issue text changes, I want its score to be recalculated, so that an old score is never shown for a new issue.
14. As a person who adds an adult issue, I want toddler to estimate it in person time, separate from agent minutes, so that waiting on me is not counted as agent time.
15. As a person with only a few adult issues recorded, I want `toddler plan` to show what the issue blocks and that it waits on me, with no time, so that I'm not shown a guess.

## Implementation Decisions

- **Home.** The estimator lives inside toddler, in its own folder under the layout from spec 15. It reads the timing history, the jobs and the tracker directly, and it uses toddler's sandbox, quota and provider rankings. A separate tool would copy or call back into all four.
- **Target.** An issue's target is its agent minutes: the sum of its implementation, review and merge fix stages. Calendar time from pick to landed depends on slots and quota, so it comes from the night simulation, never from the regression.
- **Backfill.** Before issues landed through the timing history have records, toddler reads its stage logs once. The start of each stage comes from the log's name, its end from the file's modified time, and its provider and role from the name. The landing commit's size and the issue's text come from git. Backfilled records are marked as backfilled and carry the same schema as recorded ones.
- **Similar-issue estimate.** Word overlap (TF-IDF cosine, computed without a library) makes a shortlist of 30 past issues. The estimate averages the agent's top 3 picks and word overlap's top 5, in log minutes. The agent must read the whole issue: judging from a short extract did worse than word overlap.
- **Agent scoring.** One short read-only agent call per new issue, on a cheap model. The agent receives the issue and the shortlist of 30 past issues with their titles, specs, what-to-build text, criteria and changed files, and never their times. It returns the 5 most similar past issues with a 0 to 10 score each, plus a task type (feature, fix, refactor, test, docs, chore or research), a complexity from 1 to 5 anchored by the project's own finished issues at each level, the expected files touched, the expected lines changed, the number of open questions in the issue and the risky areas touched. The agent never gives minutes. Each score is kept with the rubric version and the model, and is calculated again when the issue text or the rubric changes.
- **Scorer is swappable.** The scorer sits behind one interface, so another scorer can run the same backtest. The captain chose to test Jev as a scorer inside this spec, with the same 63-issue backtest as the agent scorer. That comparison needs an OpenRouter key under $1, which the captain has not yet given, so it waits for the key. The estimator's agent scorer ships without it.
- **Model.** A ridge regression on log minutes corrects the similar-issue estimate. Its eight inputs are: the similar-issue estimate in log minutes, complexity from 1 to 5, expected lines changed (in log), open questions in the issue, task type, acceptance criteria count, the parallel-safe label and the planned provider. The regression and the similar-issue estimate are blended by their leave-one-out error. The band runs from the 15th to the 85th percentile of leave-one-out residuals (split conformal). Gradient boosting waits until a few hundred issues exist and wins a backtest.
- **Few finished issues.** Under 10 finished issues, the estimate borrows from pooled history of other toddler projects on this computer, shrunk toward the project's own data with weight n divided by (n + 10). Such an estimate is marked low confidence. Pooling does not reach projects that the computer does not run.
- **Cold start.** When fewer than 3 past issues pass a similarity threshold, or the task type has never been done in the project, a read-only sandboxed agent searches GitHub for up to 5 comparable merged pull requests: same language, similar task. Each comes back with a link, why it is similar, files changed, lines added and removed, and its open-to-merge hours. The forge token stays out of the sandbox. toddler's host checks each link with its own forge access: it exists, it merged and its diff stats match. It drops anything that fails. The analogs' median change size becomes minutes through the fit of log minutes on log lines. Open-to-merge hours are human calendar time, shown as a note only. The first reference set of public fix-time buckets is used only as a size reference, never as agent minutes.
- **Adult issues.** Adult issues are estimated as their own class, in person time, never mixed with agent minutes. Until about 10 have recorded times, `toddler plan` shows what the issue blocks and that it waits on a person, with no time.
- **Checks on every run.** A walk-forward backtest reports how often the estimate falls within twice the actual time, how often the band covers the actual time, and Standardised Accuracy against random guessing. If no model beats the median of past issues, `toddler plan` shows that median and says so.
- **Night simulation.** Each run simulates 1,000 nights: each issue's minutes are drawn from a log-normal distribution at its estimate, and the queue is played through the fill rules (slots, blockers, parallel-safe). The result is a p50 and p85 finish time for the queue, in the project's local time. Quota sleeps are not modelled in this spec.
- **Output.** `toddler plan` gets an Estimates section and a Tonight section. `toddler plan --json` adds an estimates list (issue, p50 and p85 minutes, basis: similar, analogs or pooled, the neighbour numbers, the scorer and rubric version) and a tonight object. The planning role reads these fields.
- **Recording.** Each estimate given when an issue is picked goes into the timing history, so calibration can be checked later.
- **Dependencies.** No machine-learning dependency. Ridge regression is a small matrix solve.

## Testing Decisions

- Test external behaviour only: the output of `toddler plan`, the output of `toddler plan --json`, the timing history lines and the scores written. No test asserts an internal function's return value.
- **Backfill.** Fixture: a copy of old stage logs and a git history with landing commits, taken from toddler's own repository. Test that the backfilled records match the counts the research measured: 63 issues and 324 stages.
- **Similar-issue estimate and shortlist.** Test with a fixed history fixture: the shortlist has 30 issues, the estimate averages the agent's 3 and word overlap's 5 in log minutes, and an issue with no history gets no similar-issue estimate.
- **Agent scoring.** Use the fake agent from the runner fixture. Test that scores are cached by issue text and rubric version, that a changed issue is scored again, that a timed-out or malformed reply falls back to history alone, and that the agent never receives minutes in its input.
- **Model and band.** Test on the history fixture: leave-one-out error is computed for each issue, the band covers the expected share of held-out issues, and the pooled fallback is used and marked low confidence under 10 finished issues.
- **Checks.** Test that a model which does not beat the median is replaced by the median in the output, with the sentence that says so.
- **Cold start.** Use a fake GitHub response. Test that a link that does not exist, a pull request that did not merge and a diff whose stats do not match are dropped, and that the rest give minutes.
- **Night simulation.** Test with a fixed random seed that the p50 and p85 finish times are reproducible, and that parallel-safe and blocker rules change the result.
- **Adult issues.** Test that an adult issue shows waits-on-you with no time until 10 recorded times exist.
- **Backtest on the real history.** Once, in the spec's own check, run the same backtest with the agent scorer and, when a key is given, with Jev, on the 63 issues, and record both results in the evidence folder. The result is recorded, not a gate.
- Prior art: `tests/plan.test.ts` for plan output, `tests/fixtures` for fake runs, `tests/runner-fixture.ts` for the fake agent, and `tests/tracker.test.ts` for tracker reads.

## Out of Scope

- A separate estimator tool in its own repository.
- Calendar time as a regression target. It comes from the night simulation only.
- Gradient boosting or other models that need a few hundred issues.
- Quota sleeps in the night simulation. They come from the history's sleeping spans later.
- Estimating a person's adult time from editor or activity trackers.
- Human time logging of any kind. Nobody logs time by hand.
- Jev as a shipped scorer. It is compared in the backtest only; the comparison waits for an OpenRouter key.
- The planning role itself. This spec leaves the data it reads.

## Further Notes

- Issue 193 (outcomes, tokens, change size and adult claims in the timing history) is added to spec 14 by a separate task, which writes it blocked by 191. The first issue in this spec waits for it. This spec does not repeat its adult-claim recording.
- Spec 15's last issue, 229, is the first issue's blocker, so the estimator is written against the new layout.
- The issues in this spec are numbered 250 to 259.
- Estimates are advice for the planning role and for the person. Nothing in a run waits on an estimate, so a failed estimate never stops work.
