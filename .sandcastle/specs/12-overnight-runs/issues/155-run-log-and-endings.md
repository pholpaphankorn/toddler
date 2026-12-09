---
title: Every run writes its own log and says how it ended
labels: []
blocked_by: [154]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

Each `toddler run` writes its own log under `.sandcastle/logs/`, appended synchronously so a crash loses no lines. It starts with a line naming the toddler version, PID, providers and base branch; records every stop with its reason, any signal received and the summary; and ends with `run ended: <reason>`. The run holds `caffeinate -is -w <toddler pid>` as a child process for its lifetime and kills it when the run ends. Closing the terminal (SIGHUP) is a clean stop like the first Ctrl+C (`stopped: terminal closed`): state is saved to resume and the lock is removed. An `uncaughtException` or `unhandledRejection` logs its stack, marks the run `crashed: toddler bug`, removes the lock and exits 1; `RunOutcome` gains the `crashed` stop and the CLI prints it. The docs say a run meant to outlive its terminal runs under `nohup` or tmux, and that `caffeinate -s` holds only on AC power (a closed lid with no external display still sleeps).

## Acceptance criteria

- [ ] A run leaves a log file under `.sandcastle/logs/` with the start line and a final `run ended: <reason>`
- [ ] Runner scenario: SIGHUP stops the run cleanly, the job is resumable and the lock is gone
- [ ] Runner scenario: an uncaught error ends the run as `crashed: toddler bug` with exit 1, a stack in the log and no lock left
- [ ] caffeinate is started with `-is -w <pid>` and is not running after the run ends
- [ ] Docs cover nohup/tmux and the AC-power note
