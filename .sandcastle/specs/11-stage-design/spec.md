---
title: Stage design
labels: [adult]
status: open
---
# Stage design

## Problem Statement

A **stage** (one **agent**, one provider running one role, for one issue) is run by `Runner.stage()` and `Runner.runStage()`. Together they hold five jobs: limiting concurrency, taking a quota reservation when the caller didn't pass one, setting up the sandbox (install, skill links, copying the provider login), running the agent, and turning failures into a limit stop or a quota refresh. The concurrency part limits more than phol wants. Stages queue on `provider-role`, so two issues both implementing on Codex take turns. The waiting issue keeps its **slot** and its quota reservation the whole time, so with one provider two slots barely run in parallel.

## Solution

Slots and quota reservations are the only limits on how many stages run. Any number of stages with the same provider and the same role run at the same time. The rest of the Stage design is still to be grilled.

## User Stories

1. As phol, I want every free slot to work an issue as soon as quota allows, so that a run with one provider still runs issues in parallel.
2. As phol, I want to know whether Codex sandboxes running together break each other's login, so that I can decide whether [spec 6 Provider logins](../6-provider-logins/spec.md) has to come back.

## Implementation Decisions

- **Settled (phol, 2026-12-04):** the `provider-role` queue in `Runner.stage()` is removed outright and not replaced by a per-provider lock ([125](issues/125-remove-provider-role-queue.md)). It came in with the first import (`b74761e`), with no spec, ADR or comment. Slots and reservations, added later, cover what it did. It never protected the Codex login anyway: Codex implementation and review stages already overlap.
- **Settled:** the Codex login risk is handled separately and checked by hand ([126](issues/126-check-concurrent-codex-logins.md)). Every sandbox gets a copy of the host's Codex login, including its refresh token. The first copy to refresh rotates the token, and the other copies then fail with `refresh_token_reused` ([codex-login-facts](../../../docs/research/codex-login-facts.md)). Spec 6 stays paused unless that check fails.
- **Open, for the grill session:** how the stage's remaining jobs are split between Runner and a Stage module, and what its interface looks like. That covers: the reservation a stage takes when none is passed in, sandbox setup and login copying, the agent run, and failure handling (limit stop, refresh, `StageFailure`/`HostError`).

## Testing Decisions

- The test that pins the queue ("same provider/role sessions queue while distinct roles can proceed") is replaced by one showing that same-provider, same-role stages run at the same time.
- The rest is to be decided in the grill session.

## Out of Scope

- Per-sandbox Codex logins ([spec 6](../6-provider-logins/spec.md), paused).
- Slot count and quota reservation rules ([spec 9](../9-scheduling-and-quota/spec.md)).

## Further Notes

Vocabulary: [GLOSSARY.md](../../../GLOSSARY.md) (**Slot**, **Agent**, **Role**, **Provider**). In the code today the queue's map is called `slots`, which clashes with the glossary's **Slot**. Removing the queue removes the clash.
