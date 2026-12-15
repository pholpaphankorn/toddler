---
title: Bubblewrap sandbox on Linux
labels: [toddler]
blocked_by: [320]
parent: 22
status: closed
---

## Parent

[Run on a Linux server](../spec.md)

## What to build

toddler chooses its sandbox by platform: Seatbelt on macOS, Bubblewrap on Linux (and WSL2). Agents never run unsandboxed on any platform. Doctor gains a sandbox row that says which sandbox is in use and whether it works; when Bubblewrap cannot start (blocked user namespaces, or a container without the needed allowances), the row fails, doctor prints Sandcastle's fix command, and `toddler run` refuses to start with the same message. Leftover cleanup and the agent sweep recognise the `sandcastle-bwrap-` prefix beside `sandcastle-seatbelt-`.

Every secret reaches a sandbox only through the setup command's stdin into a private `0600` file, never a command line, an environment export, a toddler flag, a git remote URL or `.git/config`. The tests PR #105 added for Claude's token, and the tests that stop agents, now also run under Bubblewrap.

## Acceptance criteria

- [ ] On Linux, a stage runs in a Bubblewrap sandbox with its own private home and `/tmp` and its own process namespace; on macOS it runs in Seatbelt as before.
- [ ] No code path runs an agent outside a sandbox: when Bubblewrap is unavailable, `toddler run` exits non-zero before any stage and the message names the fix.
- [ ] Doctor shows the sandbox row, passing on a working runner and failing with the fix command when user namespaces are blocked, using a fake Bubblewrap for the failing case.
- [ ] Test, under Bubblewrap on the Linux CI of [issue 320](320-linux-ci-for-toddler.md): with a distinctive fake token, no argument of any command toddler starts for the sandbox and no line of the live process listing during the stage contains it.
- [ ] Test, under Bubblewrap: the token reaches the sandbox only as stdin of the setup command into a `0600` file, and is absent from toddler flags, the exported environment before that file is read, git remote URLs and `.git/config`.
- [ ] Test, under Bubblewrap, with the fake token also declared in the project's `.sandcastle/.env`: bwrap's command line and the process listing still hold no token.
- [ ] The agent-stop tests (stopping a session kills its whole process group, nothing survives) pass under Bubblewrap.
- [ ] Leftover cleanup and the agent sweep remove stale `sandcastle-bwrap-` leftovers and never touch one a live run holds.
- [ ] The Seatbelt-specific tests still pass on macOS.
