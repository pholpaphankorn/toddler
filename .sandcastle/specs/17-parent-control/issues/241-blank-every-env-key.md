---
title: Blank every key from the env file in the sandbox
labels: [toddler]
blocked_by: [240]
parent: 17
status: closed
---

## Parent

[Parent Controls](../spec.md)

## What to build

Sandcastle copies every key in `.sandcastle/.env` into the sandbox. Toddler blanks only 11 named keys today. Change it to blank every key from that file, so an agent sees none of them. A project that needs a token inside the sandbox must set it another way; `doctor` names the change when the file has keys, so phol sees it before the next run.

## Acceptance criteria

- [ ] A key added to `.sandcastle/.env` with no toddler change is blank in a sandbox stage's environment.
- [ ] The 11 keys that were blanked before are still blank.
- [ ] `doctor` names the keys it blanks when the env file has any, and says so when it has none.
- [ ] A test puts a fake key in the env file and asserts the stage environment does not carry its value.
