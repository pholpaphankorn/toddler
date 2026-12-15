---
title: Rewrite the README around "Issue is all you need" and bring its reference sections up to date
labels: [toddler]
blocked_by: [187, 188, 189, 190, 191]
parent: 14
status: closed
---
## Parent

[Small wins](../spec.md)

## What to build

The README opens with the title "Issue is all you need" and describes toddler as an automated agentic workflow for software development. It describes the nightly routine in the order a person does it: decide and write issues in the day, run `toddler` at night, leave the terminal and Mac on, and let the screen lock. It says toddler runs unattended and lands its own work, and drops the "leave a pull request for a grown-up" framing. Its reference sections are brought up to date with the five features: setup labels, the terminal bell and window focus, model lists in place of the old "no automatic model substitution" rule, init's proposed commands, and the timing history.

## Acceptance criteria

- [x] The README's title line is "Issue is all you need".
- [x] The README describes toddler as an automated agentic workflow for software development, not a personal one.
- [x] The nightly routine is described: day writes issues, night runs `toddler`, terminal and Mac left on, screen may lock.
- [x] The README says toddler lands its own work, and no longer says that a grown-up accepts the pull request.
- [x] The "no automatic model substitution" rule is replaced by the model-list rule.
- [x] Each reference row for labels, `setup`, `init`, `roles.<role>.models`, the bell and the timing history matches the shipped behaviour, checked by hand against the code and recorded in this issue.
- [x] The README mentions no personal names and no private paths.

## Checked by hand against the code

- Labels / `setup`: `src/forge.ts` `toddlerLabels` and `setupLabels` (existing kept, GitHub case conflict, per-label failures named), `src/main.ts` setup (only `issues: forge`, then doctor).
- `init`: `src/main.ts` `proposeCommands` and `src/stage.ts` `proposeCommands` (empty fields only, one run each in a sandbox, passes written, no provider noted).
- `roles.<role>.models`: list rule in the README Queue and roles section, from issue 189 (`src/config.ts`, `src/scheduler.ts`); no "no automatic model substitution" text remains.
- Bell: `src/terminal-notify.ts` and `src/session.ts` (run end, attention, 500 ms forced shutdown).
- Timing: `src/timing.ts`, `src/runner.ts`, `src/landing.ts`, `src/main.ts` (`logs/timing.jsonl`, event names and fields).
