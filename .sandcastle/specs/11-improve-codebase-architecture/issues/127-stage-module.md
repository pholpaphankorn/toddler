---
title: Run each stage, and Landing's verify, through one Stage module
labels: []
blocked_by: [125]
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

Everything that happens inside a stage's sandbox moves out of Runner into a Stage module: creating the sandbox, install, skill links and login copying, building and running the agent, spotting the provider's limit line, preparing a merge fix round, the checks after the agent (dirty tree, reviewer moved commits, merge fix ancestry, octopus merges), formatting and committing, verify, and teardown. Stage takes an abort signal, not a quota reservation, and knows nothing about the Scheduler. It returns the checked commit, the verification output and the stage log, or fails with a `StageFailure` carrying the log and any provider limit. `HostError` and `StageFailure` live in the Stage module, and a host git failure inside a stage still ends the run.

Stage also verifies a given commit in a fresh sandbox with no agent. Landing uses that in place of building its own sandbox, and still decides itself that a failed verify starts a merge fix round.

Stage gets everything it needs when it is built (sandcastle, the sandbox provider, config, root, git, authentication, clock). The CLI builds it and gives it to Runner. Runner keeps only the scheduling around a stage: run it under the caller's reservation, and on failure stop the provider for its limit or refresh quota. A reservation is always required. Runner's optional sandcastle and sandbox-provider fields and its stage-log map go away.

Behaviour of a run does not change. Codex and Claude Code differences move into Stage as they are.

## Acceptance criteria

- [ ] Runner no longer creates sandboxes or runs agents itself; every stage goes through Stage, and Runner holds no sandcastle or sandbox provider of its own.
- [ ] Landing's verify runs through Stage, and a failing verify still starts a merge fix round from the same merge.
- [ ] Stage's own tests, on real git with a fake sandcastle, cover: merge fix round preparation and its checks, a reviewer that moves commits, formatter commits, verify pass and fail, the model and effort given to the agent, and a provider limit seen in the agent's output.
- [ ] Workflow tests that replaced `runner.stage` on the instance now pass a fake Stage to Runner, with the same assertions.
- [ ] Calling Runner's stage without a reservation is no longer possible.
- [ ] A host git failure during a stage still ends the run; any other stage failure still puts the issue in needs attention with its log.
- [ ] The full test suite passes.
