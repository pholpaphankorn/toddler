---
title: Stage builds each agent through its provider's adapter
labels: []
blocked_by: [133]
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

Everything about *running* a provider moves onto the adapters from [133](133-provider-adapters.md). Each adapter is built by a factory that takes its local-login reader, real by default, which replaces the separate Codex and Claude login functions. Each adapter builds the agent for a stage from sandcastle, the model and the effort. It returns the setup command and its stdin (Codex: its login file; Claude: none), and the agent with its login and environment (Claude: its token, the private temp directory, no nonessential traffic), already wrapped with the private-home fixes and the variables it must clear. It also names the signal that stops its agent.

Stage takes the provider registry in place of its authentication functions, still takes sandcastle, and asks the adapter for the agent instead of branching on the provider. The shared sandbox helpers stay provider-agnostic: stopping the agent takes the signal from the adapter, and the private-home wrapper takes the extra variables and environment from it. The login check at the start of a run asks the adapter.

Behaviour of a run does not change. When this lands, no `provider === "codex"` or `"claude"` comparison is left outside the providers folder.

## Acceptance criteria

- [ ] Stage, the agent helpers and the CLI no longer compare a provider's name; Stage gets the registry through its constructor.
- [ ] Each adapter's tests check the agent it builds on a fake sandcastle with a fake login: Codex gets its login through the setup command's stdin and clears the Claude token; Claude gets its token and private temp directory in the environment; each names its stop signal.
- [ ] Stage's tests use a fake adapter and check that the model and effort reach it, and that a line the adapter's limit reader recognises comes back on the stage failure. The Codex-specific checks leave Stage's tests.
- [ ] The agent-stop tests pass the signal name and still pass.
- [ ] A missing login at the start of a run still stops only that provider.
- [ ] `grep` finds no `=== "codex"` or `=== "claude"` outside the providers folder.
- [ ] The full test suite passes.
