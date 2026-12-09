---
title: Waits that never end: landing polls and commands with no time limit
labels: [wayfinder:grilling, adult]
blocked_by: []
parent: 12
status: closed
assignee: phol
---
## Question

From the [audit](141-failure-audit.md) (risk 6): landing polls forever when CI never finishes or auto-merge never fires, and the install, format and verify commands run with no timeout and ignore the abort signal, so a hung verify blocks every landing behind it. Also, a run whose providers are all stopped "unverified" sleeps in 30-minute loops forever. Decide, for each, a limit (time or polls), what happens when it is hit (needs attention, a merge fix round, killing the command, ending the run), and whether sandcastle's 600 s idle timeout on a quiet agent should change. Decide the scenario tests it adds to [How the overnight tests are built](146-overnight-tests.md).

## Answer

Grilled with phol, 2026-12-09. Every wait gets a limit, except sleeping on quota.

| Wait | Limit (config, default) | When it runs out |
|---|---|---|
| Landing: a delivered request stays `waiting` (CI never finishes, auto-merge never fires) | `landingTimeoutMinutes`, 3 h | **Needs attention**, reason `landing-stuck`, with the request link. The clock counts only while the run is online ([144](144-transient-outside-failures.md)). It restarts on every delivery (a merge fix round, the base merged in), and from zero in each new run, with nothing saved in `state.json`. |
| Install, setup, format and verify in a sandbox (stage and landing verify) | `commandTimeoutMinutes`, 1 h, one limit for all | The command is killed and handled as that check failing ([143](143-agent-fixable-failures.md)). Format or verify goes back to the agent with a note ("verify ran past 1 h"); install or setup is retried as it was. Each counts toward the 6 stage failures in a row. A timed-out landing verify is a merge fix round (trigger `verify`), which frees the landing queue. |
| A whole stage (an agent that keeps printing) | `stageTimeoutMinutes`, 3 h | The stage is stopped and counts as one stage failure, sent back with a note to finish in smaller steps. Sandcastle's 600 s idle timeout stays as it is. |
| Quota reads that keep failing ("unverified") while the network is up and the login works | none | The run keeps **sleeping** with no limit, so phol's reserved quota is never spent blind. The log says `[quota] <provider> unverified since <time>` once an hour, and the end-of-run summary names it. The same holds when every provider is login-stopped ([145](145-login-expiry-mid-run.md) left that limit here): sleep with no limit, the summary naming the login command. Offline is [144](144-transient-outside-failures.md). |

- **Interrupt** kills a running sandbox command (by closing its sandbox), so an interrupt ends the run at once. Sandcastle's `exec` takes no timeout or abort signal today, so toddler enforces both itself.
- CI that fails (not hangs) already goes to a merge fix round (`ci-failed`, capped by `maxMergeFixRounds`); unchanged.
- **Glossary**: **Needs attention** lists a request that waited too long to land.

**Scenario tests (A)** in `tests/overnight.test.ts`, on the fake clock: CI stays `waiting` past the limit → needs attention and the run ends; a hung verify is killed, goes back to the agent, and the retry lands; a hung landing verify is killed → merge fix round, and the job behind it still lands; a stage past its limit counts as one stage failure; an interrupt during a hung install ends the run at once; quota reads that keep failing make the run sleep and never end it. **Smoke step (C)**: the fake agent's verify sleeps past a short `commandTimeoutMinutes`.
