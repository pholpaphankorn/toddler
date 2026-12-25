---
title: Overnight runs
labels: [adult]
status: closed
---
# Overnight runs

## Problem Statement

phol starts `toddler run` in the evening and comes back in the morning to find it stopped hours ago, with most of the backlog untouched. There's no run log, so nobody knows why. A code read ([failure audit](issues/141-failure-audit.md)) found many ways a night goes wrong today:

- **One network blip ends the whole run.** Every fill pass runs a base `git fetch` and a `gh pr list` per unstarted issue, outside `attend`. One failure, or one call past the 30 s command timeout, becomes a host error. This happens hundreds of times a night. A `gh` rate-limit error in fill does the same.
- **The Mac sleeps**, and the network is usually down when it wakes.
- **Claude's ~8 h access token is never renewed.** Quota reads then fail, Claude stops as "unverified", and with Codex stopped too the run sleeps in 30-minute loops forever. A Codex sandbox can break phol's own Codex login (`refresh_token_reused`).
- **Transient failures park issues for the night.** A failed push is `refused`, and so is anything containing "refused" (`ECONNREFUSED`). A `gh` failure in a landing poll parks the issue. A parked issue is skipped for the rest of the run.
- **Failures an agent could fix park with no retry**: uncommitted files, no commits, the formatter or verify failing, an unreadable review report, a flaky `npm ci`, the idle timeout.
- **Some waits never end**: landing polls with no limit (CI never finishes, auto-merge never fires). Install, format and verify have no timeout and ignore the abort signal, so a hung verify also blocks every landing behind it.
- **A dead run leaves `runner.lock` behind** (closing the terminal is enough), so the next run refuses to start. An agent that breaks its worktree's git ends the whole run.
- **Space leaks slowly**: kept and crash-left worktrees (60 MB of `node_modules` each), local branches and saved verify output in `state.json` are never freed, and nothing checks free disk space.
- **phol's own uncommitted edits stop local landing**, and the run refuses to start on a dirty tree.

## Solution

A run ends only when the backlog is done or something truly needs phol. Anything an agent or toddler can get past is handled inside the run, and nothing parks an issue for it. When toddler itself throws, that's a bug to fix, not a way for a run to end.

- Every run writes its own log, keeps the Mac awake for as long as it runs, and says how it ended. A run that died with no last word is reported by the next one, which also clears the stale lock and resumes.
- **Offline** (no network) never ends the run or parks an issue. The run starts nothing, checks every 5 minutes, and carries on when the network is back. Rate limits sleep until the reset. Unknown forge errors back off, and end the run only after an hour of nonstop failure. An expired forge login ends it at once, because it blocks everything.
- Every stage failure an agent can fix goes back to the agent with a note, or is retried as it was. An issue needs attention only after 6 stage failures since the last review that ended with a verdict.
- A local login that expires is renewed on the host, and the stage is retried. If that doesn't work, that provider is stopped and the other one takes over. The stop lifts once a fresh login check passes.
- Every wait has a limit (landing 3 h, a sandbox command 1 h, a stage 3 h), except sleeping on quota. Toddler polls every outside server at no more than half its limit.
- Toddler cleans up after each issue, sweeps leftovers at start-up, and waits instead of failing when free disk runs low.
- Local landing goes ahead past phol's uncommitted edits unless they touch the same files. If they do, the job waits.
- Tests prove all of this: Runner-level scenario tests in `npm test`, and a fake-agent smoke run of the real CLI.

## User Stories

1. As phol, I want a run to keep going through a network outage, so that a dropped Wi-Fi at 2 am doesn't end the night.
2. As phol, I want an offline run to start no agents and land nothing, so that no tokens are spent on work that can't reach the forge.
3. As phol, I want an offline run to check the forge every 5 minutes with no limit, so that it picks up again however long the outage lasts.
4. As phol, I want toddler to tell offline from a real forge failure with a plain no-auth HTTPS request to the forge's host, so that an expired login never looks like an outage.
5. As phol, I want a stage that failed because its agent lost the network to re-run as it was once the network is back, at no cost to the issue, so that outages never use up the failure budget.
6. As phol, I want a forge rate limit to sleep the run until the reset, so that toddler stops hitting the limit and then carries on.
7. As phol, I want an unknown forge error to skip only that issue or poll and retry it with backoff, so that one bad call doesn't hold up the rest of the backlog.
8. As phol, I want the run to end with the reason when the same call has failed nonstop for an hour, so that a real, lasting fault doesn't spin forever.
9. As phol, I want an expired `gh` or `glab` login to end the run at once with the reason, so that I know to log in again rather than finding a night of skipped work.
10. As phol, I want `refused` to mean only a real rejection from the forge, so that `ECONNREFUSED` and other network errors never park an issue.
11. As phol, I want a failed landing poll to retry on the next poll instead of parking the issue, so that a flaky `gh` call doesn't stop a landing.
12. As phol, I want fill and landing to share one base fetch, so that toddler never collides with itself on the base ref's lock.
13. As phol, I want a base-ref lock held by something else to be retried, and deleted once it's over 10 minutes old, so that a stray IDE fetch or a killed git doesn't stop the run.
14. As phol, I want an agent that breaks its worktree's git to cost one stage failure while toddler recreates the worktree from the branch, so that it doesn't end the whole run.
15. As phol, I want only non-network git on the main repo (a corrupt repo, a full disk) to end the run, so that host errors are kept for faults only I can fix.
16. As phol, I want the run log to note going offline, every hour still offline, and coming back, so that I can see in the morning what the night was like.
17. As phol, I want the end-of-run summary to show the total time offline and in rate-limit sleeps, so that I can tell a slow night from a broken one.
18. As phol, I want an implementer that leaves uncommitted files to get another stage with a note listing them, so that the agent commits or deletes them instead of the issue parking.
19. As phol, I want toddler never to commit files an agent left behind, so that junk and secrets stay out of host commits.
20. As phol, I want files a reviewer leaves uncommitted to be discarded and its verdict used as normal, so that a messy review still counts.
21. As phol, I want "no commits", a failing formatter and a failing verify to go back to the implementer with the output tail as feedback, so that the agent can fix them in the same run.
22. As phol, I want a reviewer that moved commits to have the branch reset to the reviewed head and the review run again with a "do not commit" note, so that reviewers can't rewrite the work.
23. As phol, I want an unparseable review report to re-run the review with the required format and the parse error, so that a formatting slip doesn't park the issue.
24. As phol, I want an agent that switched branches to have the assigned branch checked out again and the stage re-run with a note, so that the work stays on the issue's branch.
25. As phol, I want a failing merge fix check to start another merge fix round with the failed check as the note, so that merge fixes get past their own checks.
26. As phol, I want a failed sandbox install or setup, an idle timeout, or an agent error that isn't a limit to re-run the same stage as it was, so that flaky infrastructure doesn't park work.
27. As phol, I want an issue to need attention only after 6 stage failures since the last review that ended with a verdict (`maxFailedStages`), so that a truly stuck issue stops burning tokens while one-off failures don't.
28. As phol, I want any passing stage, or a new run, to reset the failures-in-a-row count, so that an issue that recovers isn't penalised later.
29. As phol, I want the failures-in-a-row count kept apart from review rounds, so that a stage failure never uses up a review round.
30. As phol, I want toddler to recognise a dead login from the agent's stream (`loginSignal`), so that it's handled as a login problem and not as an ordinary failure.
31. As phol, I want a stage that fails on login to get one host renewal and one retry, and to cost nothing, so that an expired access token doesn't spend an issue's budget.
32. As phol, I want a provider whose renewal fails, or whose retry fails on login again, to be stopped while the job goes to the other provider, so that the night carries on with what still works.
33. As phol, I want a login stop to lift once a fresh host login check passes, checked on the quota-read timer, so that the provider comes back as soon as I log in again.
34. As phol, I want a provider with no login at startup to be stopped and lifted the same way, instead of locked out for the whole run, so that logging in mid-run is enough.
35. As phol, I want toddler to renew a provider's access token on the host before a stage when under 2 h is left, so that stages rarely start with a token about to die.
36. As phol, I want Codex sandboxes to keep their refresh token until a by-hand check shows Codex works without one, so that an untested change can't break every Codex run.
37. As phol, I want the run log to say when a login was renewed or a provider stopped, with the sign-in command, and the summary to list every provider still login-stopped, so that I know exactly what to run in the morning.
38. As phol, I want a run with every provider login-stopped or quota-unverified to sleep with no limit, so that my reserved quota is never spent blind and the run resumes once I fix it.
39. As phol, I want a request stuck `waiting` for over 3 h while online to need attention as `landing-stuck` with its link, so that CI that never finishes or auto-merge that never fires gets my eye.
40. As phol, I want the landing clock to restart on every delivery and in every new run, so that a merge fix round or a restart isn't counted against the request.
41. As phol, I want install, setup, format and verify in a sandbox killed after 1 h (`commandTimeoutMinutes`) and handled as that check failing, so that one hung command can't freeze the run.
42. As phol, I want a timed-out landing verify to become a merge fix round, so that the landing queue behind it moves.
43. As phol, I want a stage over 3 h (`stageTimeoutMinutes`) stopped and counted as one stage failure with a note to work in smaller steps, so that an agent that keeps printing can't hold a slot all night.
44. As phol, I want an interrupt to kill running sandbox commands, so that Ctrl+C ends the run at once.
45. As phol, I want quota reads that keep failing to log `unverified since <time>` once an hour and be named in the summary, so that I can see why the run slept.
46. As phol, I want toddler to poll every outside server at no more than half its limit, so that the agents' own `gh` calls and mine never run out of budget because of toddler.
47. As phol, I want `hasRequest` asked once per issue per run, so that a large backlog can't exhaust GitHub's hourly budget.
48. As phol, I want landing to poll each request every 120 s by default with a floor of 30 s, so that landing stays well under the GraphQL budget.
49. As phol, I want a 429 from a quota endpoint to wait for `Retry-After` (else 240 s), say "rate limited", and log its rate-limit headers once, so that the real limit gets settled and the message stops blaming the wrong scope.
50. As phol, I want every run to write its own log under `.sandcastle/logs/`, synchronously, so that a crash loses no lines.
51. As phol, I want the run log to start with the toddler version, PID, providers and base branch, and end with `run ended: <reason>`, so that I can tell how each night ended.
52. As phol, I want the run to keep the Mac awake with `caffeinate -is -w <toddler pid>` for as long as it runs, so that the Mac doesn't sleep under the run (on AC power) and is never left held awake after a run that died.
53. As phol, I want the next run to report a previous run whose log has no final line, with its last line, so that a death nothing could catch (kill -9, power loss, out of memory) is still seen.
54. As phol, I want a lock whose PID is dead, or reused by another process, cleared at start with a log line, so that a dead run never blocks the next one.
55. As phol, I want a live run's lock still to refuse a second run, so that two runs never work the same repo.
56. As phol, I want closing the terminal (SIGHUP) to stop the run cleanly like Ctrl+C, so that state is saved to resume and the lock is removed.
57. As phol, I want an uncaught error to log its stack, mark the run `crashed: toddler bug`, remove the lock and exit 1, so that each one becomes a fix issue instead of a silent death.
58. As phol, I want a job left mid-stage by a dead run to resume at its saved status at no cost, so that a crash doesn't use up the issue's budget.
59. As phol, I want a merge, rebase or cherry-pick the host left half-done in a worktree to be aborted and redone before the resumed step, so that a crash mid-merge doesn't end the next run.
60. As phol, I want a landed issue's worktrees and its local, tracking and remote branches deleted, so that a night leaves nothing behind for landed work.
61. As phol, I want an issue that needs attention to keep its worktree and branches but drop ignored files, so that I can inspect it without 60 MB of `node_modules` per issue.
62. As phol, I want verify worktrees thrown away after every verify, clean or dirty, so that they never pile up.
63. As phol, I want a start-up sweep, once the lock check shows no live run, that removes verify worktrees and the leftovers of landed, closed or dropped issues, so that crash-left space comes back.
64. As phol, I want `state.json` to drop saved verify output once it has been used, so that the state file stays small and quick to save.
65. As phol, I want a run with under 5 GB free to sweep, then start no new stage and wait like offline until space is back, so that a full disk never ends the run or parks an issue.
66. As phol, I want every cleanup delete to be best effort and logged, so that a failed delete never stops an issue or the run.
67. As phol, I want local landing to go ahead when my uncommitted edits don't touch the landed paths, so that I can keep working in the repo while toddler runs.
68. As phol, I want a landing that would touch my uncommitted files to wait (not refused, not needs attention, no landing-stuck clock), and land once I stash, discard or commit, so that toddler never overwrites my edits.
69. As phol, I want toddler never to stash, commit, reset or delete my uncommitted files, so that a crash can't leave my edits half-moved.
70. As phol, I want `toddler run` to start on a dirty tree, so that my uncommitted edits don't block a night's work.
71. As phol, I want the files tracker to read issues from the base branch's commit, so that a half-written, uncommitted issue file is never built.
72. As phol, I want the two sleep-based tests that flake under load fixed, so that `npm test` stays trustworthy while toddler runs 10 stages at once.
73. As a toddler developer, I want one shared Runner fixture for the workflow and overnight tests, so that each overnight scenario is a few lines on the same fakes.
74. As a toddler developer, I want each overnight behaviour covered by a Runner scenario that injects its failure through the real Stage, scripted outside calls and the fake clock, so that the tests prove what a night does, not how the code is laid out.
75. As a toddler developer, I want `npm run smoke:overnight` to run the real CLI with real git and sandboxes against a scripted, misbehaving fake agent and a flaky local origin, so that I can check the whole run end to end before a release.
76. As phol, I want the smoke run to use a temp home and config dirs, never my real logins, so that running it can't touch my subscriptions.

## Implementation Decisions

**Run outcome and failure classes**
- What happens to a failure is decided by its class: *offline*, *rate-limited*, *transient* (5xx, timeout, unknown), *auth*, *refused*, *stage failure* (agent-fixable or flaky), *login*, and *host error*. Only *auth*, a transient call failing nonstop for 1 h, and a host error (non-network git on the main repo) end the run. `attend`'s catch no longer turns "rejected / denied / refused / permission" text into `refused`. `refused` is only a real forge rejection: `! [rejected]`, `remote rejected`, a protected branch, or 403 / `permission denied` on a push or merge.
- `RunOutcome` gains the time spent offline, the time in rate-limit sleeps, the providers still login-stopped (with their sign-in command), the providers quota-unverified, the jobs waiting on uncommitted base edits, and the `crashed` stop. The CLI prints them.
- **Needs attention** reasons are now `review-cap`, `merge-fix-cap`, a required human review, `refused`, `landing-stuck` (new) and `stage-failed` (only at the cap). The glossary already says this.

**Offline and outside failures** ([144](issues/144-transient-outside-failures.md))
- A new **reachability probe** is injected into the Runner. It sends one no-auth HTTPS request to the forge's host. Any HTTP response means online. With forge `none` there is nothing to probe.
- After any failed network git or `gh`/`glab` call, the probe runs. Offline: no stage starts and landing pauses, while running stages finish or fail. The probe repeats every 5 min on the clock with no limit. The run log notes going offline (with the error), every hour still offline, and coming back.
- Online failures: a rate limit sleeps until the reset from `gh api rate_limit`, or 15 min if that fails too. Transient errors skip that issue or that poll and back off 1, 2, 4… up to 15 min per call; 1 h of nonstop failure of the same call ends the run with the reason. Auth ends the run at once.
- A stage that fails while offline doesn't count toward `failedStages` and re-runs as it was.
- One shared base fetch: a caller that asks while a fetch is in flight waits for it and shares its result. On `cannot lock ref` it retries every few seconds for up to 1 min, and deletes a lock file over 10 min old.
- Git in an issue's worktree that fails (an agent broke its state) is a stage failure: the worktree is removed and recreated from the branch.

**Stage failures go back to the agent** ([143](issues/143-agent-fixable-failures.md))
- The job gains `failedStages`; config gains `maxFailedStages` (default 6). Every stage-failure kind adds to it, across both roles. A review that ends with a verdict (`approved` or `changes_requested`) resets it, and so does a later run retrying the issue; a passing implementation stage does not, so a failure that recurs after every implementation still reaches the cap ([181](issues/181-review-verify-back-to-implementer.md)). It never touches `reviewRounds`. At the cap the issue needs attention as `stage-failed`, with the last failure as its detail.
- Implementation: uncommitted files → another implementation stage in the same worktree with a note listing the paths. No commits or a failing formatter → another implementation stage with the failure as feedback, on the same path as review findings.
- Review: uncommitted files are discarded to the reviewed head and the verdict is used. Moved commits → reset to the reviewed head, and the review re-runs with "do not commit; report findings only". Unparseable report → the review re-runs with the format and the parse error. Verify of the implementation head runs in its own sandbox at the same time as its review, never before it and never after it, and takes its own session slot under the machine-wide cap. A head is approved only when verify passed and the review approved that exact SHA. A failing verify discards the review's verdict (approving or not) and goes to another implementation stage with the output tail; it adds to `failedStages`, never resets it and never touches `reviewRounds`. A review that re-runs on a head that already passed verify does not verify it again ([181](issues/181-review-verify-back-to-implementer.md)).
- Branch switched → the assigned branch is checked out again and the stage re-runs with a note. A failed merge fix check → another merge fix round with the check as the note. Install or setup failure, idle timeout, or a non-limit agent error → the same stage runs again with no note, and the scheduler may pick the other provider.
- Toddler never commits files an agent left.

**Logins** ([145](issues/145-login-expiry-mid-run.md))
- Each provider adapter gains `loginSignal(line)` beside `limitSignal`. It matches Claude's `authentication_failed` / `api_error_status: 401` lines and Codex's "access token could not be refreshed" error.
- Adapters gain a host login check and a host renewal (Claude: host `claude auth status`, then a fresh Keychain read; Codex: app-server `account/read {"refreshToken":true}`), injected so tests can fake them.
- Before handing a sandbox a login, toddler renews on the host when the token has under 2 h left (Claude `expiresAt`, Codex JWT `exp`).
- A stage failing on login gets one renewal and one retry, and costs nothing. A failed renewal, or a second login failure, stops that provider and puts the job back to ready. A **login stop** lifts on the quota-read timer once a fresh host login check passes. The same holds at startup, replacing the permanent lock on a provider with no login. With every provider login-stopped, the run sleeps with no limit.
- A Claude renewal counts only if the Keychain `expiresAt` moved later; otherwise it is a failed renewal. This replaces a by-hand check of renewal on the current CLI (165, kept open as an optional check).
- Codex sandboxes keep today's refresh token copy, accepting the `refresh_token_reused` risk (phol may need `codex login` after a run). Blanking it waits on the by-hand check in 166, done later as its own issue.
- Log lines: `[login] <provider> renewed` and `[login] <provider> stopped: login expired; run <sign-in command>`.

**Waits with limits** ([147](issues/147-waits-that-never-end.md))
- Config: `landingTimeoutMinutes` (180), `commandTimeoutMinutes` (60), `stageTimeoutMinutes` (180).
- A request `waiting` past the landing limit, counted only while online, needs attention as `landing-stuck` with its link. The clock restarts on every delivery and from zero in each run, with nothing saved.
- Toddler enforces its own timeout and abort on sandbox commands (sandcastle's `exec` takes neither). A timed-out format or verify goes back with "ran past 1 h". A timed-out install or setup is retried. A timed-out landing verify is a merge fix round (trigger `verify`). Each counts toward `failedStages`.
- A stage past its limit is stopped and counts as one stage failure, with a note to finish in smaller steps. Sandcastle's 600 s idle timeout stays.
- Interrupt closes running sandboxes, killing their commands.
- Quota reads that keep failing sleep with no limit, logging `[quota] <provider> unverified since <time>` hourly.

**Polling margins** ([150](issues/150-polling-margins.md))
- Rule: every outside server is called at no more than half its limit.
- `hasRequest` is asked once per issue per run and remembered; requests toddler opens itself are known without asking.
- `landingPollSeconds` defaults to 120, with a floor of 30.
- Quota read gap and poll interval stay at 120 s, fixed. A quota 429 waits for `Retry-After`, or 240 s without one. The provider is stopped for new stages until then, the message says "rate limited", and the response's rate-limit headers are logged once.

**Run log, lock and crashes** ([148](issues/148-dead-run-leftovers.md), settled while charting)
- Each run writes its own log under `.sandcastle/logs/`, appended synchronously. It holds a start line (version, PID, providers, base branch), every stop with its reason (a stack for host errors and crashes), any signal received, the summary, and a final `run ended: <reason>`.
- The run holds `caffeinate -is -w <toddler pid>` for its lifetime, a child process killed when the run ends. `-w` makes caffeinate exit on its own when toddler dies any way (kill -9, out of memory), so it is never orphaned. No watchdog.
- `runner.lock` holds the PID and the process start time. At start, a live PID with the same start time refuses the run, as today. A dead or reused PID is cleared with `cleared stale lock left by run <pid>`. No `--force`.
- Alongside the stale-lock check, the previous run log is checked for its final line. If it has none, toddler logs and prints `previous run <pid> ended without a final line …; last line: …`.
- SIGHUP is a clean stop like the first Ctrl+C (`stopped: terminal closed`). `uncaughtException` / `unhandledRejection` log the stack, mark the run `crashed: toddler bug`, remove the lock and exit 1. The docs say a run meant to outlive its terminal runs under `nohup` or tmux.
- A resumed job's interrupted stage costs nothing. A merge, rebase or cherry-pick the host left in progress in a worktree is aborted and redone before the resumed step.

**Cleanup and disk** ([152](issues/152-cleanup-after-issues.md), [151](issues/151-local-resources.md))
- Every delete is best effort and logged.
- Landed: the kept stage worktree, local branch, verify worktree and branch, tracking ref, and (on a forge, once merged) the remote branch are deleted. A remote that's already gone counts as success.
- Verify worktrees are always removed after verify.
- Needs attention: the worktree and branches are kept, and only ignored files are cleaned (`git clean -fdX`).
- Start-up sweep, after the stale-lock check: every verify worktree and branch, and the worktrees and branches of issues landed, closed or no longer in the backlog, then `git worktree prune`. It keeps resumable and needs-attention worktrees and never touches `$TMPDIR`.
- `state.json` clears saved verify output once a job lands or its merge fix round has used it.
- A free-space reader is injected into the Runner. Before each stage, under 5 GB free (fixed): sweep. If still under, start nothing new and wait like offline (every 5 min, logged `waiting: low disk (N GB free)`).

**Uncommitted changes on the base** ([153](issues/153-uncommitted-changes-on-base.md))
- Local landing drops its `git status --porcelain` refusal. It compares the landed paths (`git diff --name-only <base> <sha>`) against dirty, staged and untracked paths, leaving out ignored files. No overlap: `git merge --ff-only`. An overlap, or `--ff-only` refusing: the job waits on the landing loop. It is not `refused`, has no landing-stuck clock, logs once and is listed in the summary. Once phol commits the edits, the existing `moved` flow takes over.
- The start-up "commit or stash" check is removed for every forge.
- The files tracker reads issues and specs from the base ref new worktrees start from (`origin/<base>` for a remote forge, `refs/heads/<base>` for `forge: none`), not the working tree, reusing fill's base fetch.

**Never**: a stash of phol's files, toddler committing agent leftovers, a watchdog, shrinking production waits for tests.

## Testing Decisions

- **A good test checks only what can be seen from outside**: the `RunOutcome`, each issue's final job status, files and branches on disk, and the waits taken on the fake clock wherever a behaviour names a number. Never log text (except where a behaviour is a log line) or internal call order.
- **The one main seam is the Runner** ([146](issues/146-overnight-tests.md)). `fixture`, `realStage`, `scripted` and the fakes move out of the workflow tests into a shared runner fixture. A new overnight test file holds the scenarios. A failure is injected three ways: the real Stage over a misbehaving fake sandcastle (forgets to commit, exits 1, prints a login or limit line, hangs), scripted outside calls ("fail N times as offline / rate limit / auth / unknown, then succeed"), and the fake clock. The new outside things (reachability probe, free-space reader, host login check and renewal, PID liveness) are injected into the Runner the way clock, git and gh are today.
- **Each fix issue brings its own scenarios, red first**. The rows come from the tickets: 143 (one table-driven scenario per failure kind; 6 in a row; 5, a review that ends with a verdict, then 5), 144 (its nine), 145 (its six), 147, 148, 150, 152 and 153.
- **Unit tests only where a ticket named them**: adapter `loginSignal` against the research's stream lines, quota 429 handling, config validation (`landingPollSeconds` floor, the new limits), the lock check, and local landing and the files tracker on a real git repo in a temp dir (prior art: the landing repo helper used by the landing tests).
- **Prior art**: the workflow tests (fake sandcastle, forge and clock, `until`/`turn`), the stage, landing and scheduler tests, and the forge smoke.
- **Fake-agent smoke run**: `npm run smoke:overnight`, by hand on a Mac (Seatbelt; there's no CI), in under 5 minutes. One Node fake agent is installed as both `claude` and `codex` in a temp `bin/`. Issue-body markers pick its behaviour (`do-work`, `forget-commit`, `exit-1`, `limit-line`, `login-401`), and a misbehaving one misbehaves only on its first call. It replays short streams recorded once by hand into test fixtures. Fake usage commands for both providers. A temp `HOME`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME` (production change: skip the Keychain read when `CLAUDE_CONFIG_DIR` is set). `forge: none` with the files tracker, and a bare local origin behind a `git` wrapper that fails the first fetch and the first push. It checks: exit 0, every issue closed, origin's `main` has each commit, a run log exists, no leftover worktrees or `toddler/*` branches, phol-style uncommitted files untouched, a hung verify killed, no caffeinate left running after the run or after its `kill -9`, and `kill -9` + rerun and `kill -HUP` behaving as specified.
- The two sleep-based tests that flake under load move to the fake clock or an awaited event.

## Out of Scope

- A watchdog or supervisor that restarts a dead run.
- An overnight soak test on real providers.
- Toddler holding its own provider logins ([spec 6](../6-provider-logins/spec.md), paused): a full login running out (Claude about 30 days) is a login stop until phol logs in again.
- The PM role ([spec 5](../5-pm-role/spec.md), paused), new features and speed.
- Batching landing polls into one query, user-settable quota read gaps, and sweeping `$TMPDIR/sandcastle-seatbelt-*`.

## Further Notes

- This file was the wayfinder map for this spec. Each decision's full detail stays in its ticket:
  - [Every way a run ends early, parks an issue, or hangs today](issues/141-failure-audit.md)
  - [What happens when a local login expires mid-run, and whether toddler can renew it](issues/142-login-renewal-facts.md)
  - [Which stage failures go back to the agent in the same run](issues/143-agent-fixable-failures.md)
  - [Transient forge, tracker and network failures in the run loop](issues/144-transient-outside-failures.md)
  - [A local login that expires or fails to renew mid-run](issues/145-login-expiry-mid-run.md)
  - [How the overnight tests are built](issues/146-overnight-tests.md)
  - [Waits that never end](issues/147-waits-that-never-end.md)
  - [A run that dies or is killed](issues/148-dead-run-leftovers.md)
  - [The rate limits of every outside server toddler polls](issues/149-outside-server-limits.md)
  - [How often toddler polls outside servers](issues/150-polling-margins.md)
  - [What a night uses up on the Mac](issues/151-local-resources.md)
  - [What toddler cleans up after an issue, and when](issues/152-cleanup-after-issues.md)
  - [Uncommitted changes on the checked-out base branch during a local run](issues/153-uncommitted-changes-on-base.md)
- `caffeinate -s` holds only on AC power. A closed lid with no external display still sleeps; the docs say so.
- The research findings live on the unmerged `research/*` branches linked from the tickets.
- The smoke run is built by toddler and run by phol on a Mac; nothing runs it automatically.
