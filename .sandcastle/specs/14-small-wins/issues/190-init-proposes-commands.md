---
title: toddler init has an agent propose install, format and verify commands, and writes only those that pass
labels: [toddler]
blocked_by: []
parent: 14
status: closed
---
## Parent

[Small wins](../spec.md)

## What to build

After it writes the config, `toddler init` asks an agent in a sandbox to read the codebase and propose install, format and verify commands. toddler runs each proposed command once in a fresh sandbox checkout of the current commit, in the order install, format, verify. A command that exits 0 is written to the config. A command that fails or times out is not written, and its last output lines are printed. Commands already set in the config are left alone. Without an available provider, init finishes the config and says the commands were not proposed.

## Acceptance criteria

- [ ] In a repository with no commands set, `toddler init` writes the install, format and verify commands that pass, and no others.
- [ ] A proposed command that fails is not written, and its last output lines are printed.
- [ ] A command that times out is not written.
- [ ] A command already set in the config is not replaced and is not run.
- [ ] A proposed command longer than one line is not run or written.
- [ ] With no available provider, init writes the config, says the commands were not proposed, and exits normally.
- [ ] The written commands are included in init's commit with the config.
- [ ] Tests use the fake agent from the runner fixture and cover the pass, fail, timeout, set-field and no-provider cases.
