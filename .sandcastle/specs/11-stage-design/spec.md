---
title: Stage design
labels: [adult]
status: open
---
# Stage design

## Problem Statement

A **stage** (one **agent**, one provider running one role, for one issue) is run by `Runner.stage()` and `Runner.runStage()`. Together they hold five jobs: limiting concurrency, taking a quota reservation when the caller didn't pass one, setting up the sandbox (install, skill links, copying the provider login), running the agent, and turning failures into a limit stop or a quota refresh. The concurrency part limits more than phol wants. Stages queue on `provider-role`, so two issues both implementing on Codex take turns. The waiting issue keeps its **slot** and its quota reservation the whole time, so with one provider two slots barely run in parallel.

## Solution

Slots and quota reservations are the only limits on how many stages run. Any number of stages with the same provider and the same role run at the same time. A Stage module owns everything that happens inside a stage's sandbox and knows nothing about quota; Runner keeps the scheduling around it ([127](issues/127-stage-module.md)).

## User Stories

1. As phol, I want every free slot to work an issue as soon as quota allows, so that a run with one provider still runs issues in parallel.
2. As phol, I want to know whether Codex sandboxes running together break each other's login, so that I can decide whether [spec 6 Provider logins](../6-provider-logins/spec.md) has to come back.

## Implementation Decisions

- **Settled (phol, 2026-12-04):** the `provider-role` queue in `Runner.stage()` is removed outright and not replaced by a per-provider lock ([125](issues/125-remove-provider-role-queue.md)). It came in with the first import (`b74761e`), with no spec, ADR or comment. Slots and reservations, added later, cover what it did. It never protected the Codex login anyway: Codex implementation and review stages already overlap.
- **Settled:** the Codex login risk is handled separately and checked by hand ([126](issues/126-check-concurrent-codex-logins.md)). Every sandbox gets a copy of the host's Codex login, including its refresh token. The first copy to refresh rotates the token, and the other copies then fail with `refresh_token_reused` ([codex-login-facts](../../../docs/research/codex-login-facts.md)). Spec 6 stays paused unless that check fails.
- **Settled (phol, 2026-12-04, grill session):** the split between Runner and a Stage module ([127](issues/127-stage-module.md)), after 125 lands:
  - **Stage owns** what happens inside the sandbox: create it, install, skill links and login copying, build and run the agent, scan for limit lines, the branch and merge fix round preparation, the checks afterwards (dirty tree, reviewer moved commits, merge fix ancestry, octopus merges), formatting and committing, verify, and teardown. It takes an abort signal, never a reservation, and never imports the Scheduler.
  - **Runner keeps** the scheduling half as one short private method: run the stage under its reservation (`scheduler.run`), and on failure either stop the provider for its limit or refresh quota, then rethrow. Both callers pass a reservation; the path where a stage takes its own reservation is removed (only tests used it).
  - **Dependencies** come in through Stage's constructor: sandcastle, the sandbox provider, config, root, git, authentication, clock. `main.ts` builds Stage and hands it to Runner, so Runner's optional `sandcastle`/`sandboxProvider` fields and their non-null assertions go.
  - **Git failures** keep their meaning: Stage gets Runner's `git`, so a host git failure is still a `HostError` that ends the run. `HostError` and `StageFailure` move to the Stage module; Runner's `attend` checks are unchanged.
  - **Verify with no agent:** Stage also verifies a given SHA in a fresh sandbox (create, install, verify, sweep, close, delete the temporary branch) and returns pass or fail with the output's tail. `Landing.verify` uses it; Landing still decides that a failure is a merge fix round.
  - **Provider differences** (Codex vs Claude Code auth, setup, agent, limit lines) move into Stage as they are. A later Provider seam takes them out of one caller.
  - **The stage log** path is returned on the stage result and on `StageFailure`; Runner's `stageLogs` map goes.

## Testing Decisions

- The test that pins the queue ("same provider/role sessions queue while distinct roles can proceed") is replaced by one showing that same-provider, same-role stages run at the same time.
- The stage rules (merge fix preparation and checks, reviewer can't move commits, formatting, verify, model and effort passed to the agent, provider limit seen in the stream) are tested on Stage directly in their own test file: real git, a fake sandcastle. They move out of the workflow tests that build a whole Runner to reach them.
- Workflow tests that replace `runner.stage` on the instance pass a fake Stage to Runner instead; what they assert stays the same.
- Landing's verify tests go through Stage's verify with the same fake sandcastle.

## Out of Scope

- Per-sandbox Codex logins ([spec 6](../6-provider-logins/spec.md), paused).
- Slot count and quota reservation rules ([spec 9](../9-scheduling-and-quota/spec.md)).

## Further Notes

Vocabulary: [GLOSSARY.md](../../../GLOSSARY.md) (**Stage**, **Slot**, **Agent**, **Role**, **Provider**). In the code today the queue's map is called `slots`, which clashes with the glossary's **Slot**. Removing the queue removes the clash.
