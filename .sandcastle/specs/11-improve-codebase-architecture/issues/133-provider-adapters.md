---
title: Each provider's usage, limits, models, skills and checks come from its adapter
labels: [parallel-safe]
blocked_by: []
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

Claude Code and Codex each get an adapter, and a registry keyed by provider name maps each name to its adapter. This issue moves everything about *reading* a provider into its adapter: reading usage (its wire format and the Codex RPC or Claude `/usage` call), matching a usage label to a model, reading the limit line and which model a limit stops, the skill load line, its doctor checks (login, CLI version, Codex's advertised models, Claude's pins) and the `setup` sign-in commands.

Quotas' engine stops knowing provider names. It keeps the stop map, the stop conditions, the thresholds and the throttle, and its default read is still the `<PROVIDER>_USAGE_COMMAND` override when set, otherwise the adapter's read, validated and throttled as now. Quotas keeps its injected read for tests. The built-in "ordinary usage not allowed" check stops any provider whose reading says so. Claude never says so, so nothing changes. Scheduler, plan and the CLI import the registry and ask the adapter.

Provider names stay as config keys (`stopAt`, role models and efforts) and in a project's stop-condition input. The list of efforts each CLI accepts stays in config. The limits module and the skill load line are absorbed into the adapters, and the Codex RPC helper moves into the Codex adapter. Building and stopping the agent in a stage is left to [134](134-stage-agents-through-adapter.md).

Behaviour of a run, `toddler doctor`, `toddler setup` and `toddler plan` does not change.

## Acceptance criteria

- [ ] Quotas, Scheduler, plan and the CLI's doctor and setup no longer compare a provider's name; they ask the adapter from the registry.
- [ ] Each adapter has its own test file with the usage-parsing tests (moved from the workflow tests), its limit-line tests (split from the limits tests), the skill load line and model matching.
- [ ] A reading with `allowed: false` stops whichever provider gave it, with a test.
- [ ] The usage override, validation and the once-per-gap throttle work as before.
- [ ] The full test suite passes.
