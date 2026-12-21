# Feedback from running toddler on spec 14

toddler ran its own run loop on the issues of [spec 14, small wins](../../.sandcastle/specs/14-small-wins/spec.md)
(issues 187 to 193), from a separate checkout of this repository on a Mac. This file
records what was confusing, slow, broken or missing in toddler during those runs, with the
evidence for each item. The outcome and the fixes made during the runs are listed at the
end.

Each item has a kind (broken, confusing, slow or missing), what happened, the evidence,
and a suggestion.

## Setup and preview

### 1. A Claude login error points at `toddler setup` when the real cause is `CLAUDE_CONFIG_DIR`

- **Kind:** confusing
- **What happened:** the runs started from a shell that already had `CLAUDE_CONFIG_DIR`
  set to a folder without Claude credentials (as an agent tool's shell does). `toddler doctor`
  printed `FAIL claude login: Claude subscription login unavailable; run toddler setup`, and
  `toddler plan` printed the same reason as a stop. toddler skips the Keychain whenever
  `CLAUDE_CONFIG_DIR` is set, so the login it looked for was in that folder, but neither
  message says so.
- **Evidence:** `toddler doctor` and `toddler plan` output before the first run.
- **Suggestion:** name where toddler looked: "no Claude login in `$CLAUDE_CONFIG_DIR`
  (the Keychain is not read while it is set)".

### 2. `toddler plan` leaves out issues that wait on blockers

- **Kind:** missing
- **What happened:** before the first run, `toddler plan` listed issues 187 to 191 but not
  issue 192, which is blocked by the other five. Nothing in the output says 192 exists or
  what it waits for.
- **Evidence:** `toddler plan` output: `Next stages` lists #187 to #191 only.
- **Suggestion:** list blocked issues under their own heading, with the open blockers each
  one waits for.

### 3. The run log names no version

- **Kind:** missing
- **What happened:** the run log's first line reads `toddler unversioned pid … base main`.
  `package.json` has no version, so a log cannot tell which toddler commit ran it.
- **Evidence:** first line of each run log.
- **Suggestion:** log the commit of the toddler checkout (`git rev-parse HEAD` in toddler's
  own folder) when the package has no version. Issue 193 gave the package a version
  (`0.1.0`); the commit would still tell apart runs of one version.

## Watching a run

### 4. The run log records only the start and the stop

- **Kind:** missing
- **What happened:** while issues 187 and 188 went through two implementation and review
  rounds each, the run log held one line, the start. Stage starts go to the terminal
  without a time, and nothing anywhere outside the stage's own log says that a review
  asked for changes, what it found, or that `verify` passed. Following a run means listing
  `.sandcastle/logs/` and reading each stage log's last `<sandcastle-review>` block.
- **Evidence:** the run log after 20 minutes of work; the terminal output, which lists
  `[issue #187] implementation …` and `review …` lines only. Later, when issue 188 needed
  attention, the line `[issue #188] needs attention (review-cap)` went to the terminal
  only; the run log of that run still held its start line alone.
- **Suggestion:** write each stage start and end to the run log with a time, and one line
  per review verdict (`#187 review: changes requested, 2 findings`) and per verify result.
  The same lines on the terminal would show progress at a glance.

### 5. Every resumed stage says it could not fetch from origin

- **Kind:** confusing
- **What happened:** when a run picks up an issue whose worktree already exists, the
  terminal prints `Could not fetch from origin (reusing worktree at … as-is, …)` for
  branch `toddler/local-188`. The stage branch lives only in the local repository until the
  issue lands, so Sandcastle's fetch of that branch from `origin` always fails. The
  message reads like a network or sign-in problem, and it hides a real fetch failure
  among expected ones.
- **Evidence:** the first line of the terminal output of a run that resumed issue 188;
  `git ls-remote --heads origin` lists no `toddler/` branch.
- **Suggestion:** skip the fetch for a stage branch that is not on `origin`, or say that
  the branch is local only.

## Reviews

### 6. An acceptance criterion only a person can check sends review round after round

- **Kind:** broken
- **What happened:** issue 188 asks for "a manual check on a Mac with Terminal and iTerm
  saved to the evidence folder". The implementer runs in a Seatbelt sandbox with no
  window server access and cannot do that check. Every review round lists the missing
  manual check as a finding, so the issue cannot be approved by any implementation, and
  the rounds run on toward `maxReviewRounds`.
- **Evidence:** each of the first five review verdicts for issue 188 ends with the finding
  "`evidence/issue-188.md` records that the required manual check was never performed".
- **Suggestion:** have the review rules treat a criterion that needs a person or real
  hardware as out of the agent's reach: approve without it and name it in the verdict, so
  toddler can open an `adult` follow-up issue for it. The issue templates could also say
  to put such checks in their own `adult` issue.
- **Workaround during the runs:** after ten review sessions asked for changes, the check
  by hand moved out of issue 188 into its own `adult` issue, 310, blocked by 188, in a
  separate pull request. Issue 188 keeps its other criteria and is reviewed on its code
  and tests. Issue 192 still waits for 188 itself, not for the check by hand.

### 7. An issue edited during a run keeps its old text for the rest of that run

- **Kind:** broken
- **What happened:** the pull request that dropped the check by hand from issue 188 merged
  while the run was working on 188. The next two reviews still listed the dropped
  criterion; the last one had no other finding. toddler reads an issue's text when it
  takes the issue up and passes that same text to every round, so an edit on the base
  branch reaches the agents only when a later run takes the issue up again. The issue
  reached the review limit (`review-cap`) on a criterion it no longer had.
- **Evidence:** issue 188's last review verdict, written after the edit merged, whose only
  finding quotes the removed criterion; the run's terminal line
  `[issue #188] needs attention (review-cap)`.
- **What was done:** an issue that needs attention is retried only by a new run, so the
  run was stopped and started again. The new run retried 188 from round 0 with the
  current text; its first review approved it and it landed.
- **Suggestion:** read the issue again from the base branch before each round, and say in
  the round's prompt when its text changed since the last one.

### 8. Reviews keep finding new problems instead of converging

- **Kind:** slow
- **What happened:** ten review sessions for issue 188 asked for changes in a row, each
  time with four or five findings, most of them new (Ctrl+C timing, `nohup` streams,
  `stty tostop`, test races). Each round costs an implementation and a review session.
  Issue 187 converged in three reviews.
- **Evidence:** the review verdicts in the stage logs for issue 188.
- **Suggestion:** give the reviewer the previous rounds' findings and ask it to check
  those first and raise new findings only above a stated severity, so rounds converge.

## Quota and logins

### 9. Two issues used Codex's whole five-hour window in under an hour

- **Kind:** slow
- **What happened:** the first run started with Codex's five-hour window at 100% and both
  issues 187 and 188 on Codex. After about 50 minutes and eleven sessions, the window was
  at 3%, Codex stopped at the 5% threshold, and the run slept until the window reset.
  Most of the sessions were issue 188's review rounds (item 6).
- **Evidence:** `toddler doctor` before the run (five-hour 100%) and after it (3%); the
  run's `codex stopped: fiveHour remaining 3% (stop at 5%)` and `sleeping until …` lines.
- **Suggestion:** item 6 and item 8 would remove most of the cost. `toddler plan` could
  also show how much of each window the last stages used, so a person can tell how far
  the quota will go.

### 10. An expired Claude login kept Claude off for the whole run

- **Kind:** broken (partly fixed in this pull request)
- **What happened:** the Claude login stored on the Mac had expired a day before the run.
  Every usage read got HTTP 401, so toddler marked Claude "unverified" and never gave it a
  stage. toddler renews a login only before a stage, or after a stage fails on its login,
  so it never tried to renew this one, although the renewal token was still good for
  weeks. This is the overnight problem spec 12 set out to fix, reached by a path it did
  not cover: a login that expires while Claude is idle.
- **Evidence:** the run's `claude stopped: subscription usage could not be verified` line,
  which ends `Claude usage query returned HTTP 401`; the stored login's `expiresAt` a day
  in the past.
- **Fix:** a usage read refused with HTTP 401 now stops Claude for its login, so the host
  login check runs on the quota-read timer and the stop lifts only once the login works.
  A test drives a run whose first reads get 401 and checks that Claude is stopped for its
  login, checked on the host, and given the stage.

### 11. `claude auth status` no longer renews an expired login

- **Kind:** broken (fixed in this pull request)
- **What happened:** with the fix from item 10 running, the host login check passed,
  Claude's stop lifted, the next usage read got HTTP 401 again and Claude was stopped
  again. On Claude Code 2.1.336, `claude auth status` exits 0 and reports `loggedIn: true`
  for a login whose access token expired days ago, and leaves the token as it was. Spec
  12's renewal (before a stage with under 2 hours left, and after a stage fails on its
  login) runs that same command, so on this version it renews nothing: a run longer than
  the token's 8 hours, or one started with an expired token, loses Claude for the night.
- **Evidence:** the stored login's `expiresAt` was unchanged after toddler's check and
  after a run of `claude auth status` by hand; the run log shows `claude stop lifted`
  followed at once by `claude stopped: login expired`.
- **Fix in this pull request:** Claude's host login check now also reads the stored
  login's expiry and passes an expired login only when a renewal moved its expiry later,
  so the stop no longer lifts and falls on every recheck. An expired login is renewed with
  one print-mode request, `Reply with OK.` on the smallest model with no tools, in an
  empty temporary folder; that request moved the stored login's expiry eight hours ahead
  when tried by hand. A login with time left still gets only `claude auth status`.

### 12. While every provider is stopped, a login stop is rechecked only every 30 minutes

- **Kind:** slow
- **What happened:** with Codex stopped by its five-hour window and Claude stopped for an
  expired login, the run slept until Codex's reset 26 minutes later. The login stop's
  own two-minute recheck did not wake it: the sleep plan wakes for quota resets and
  otherwise at a fixed 30-minute recheck.
- **Evidence:** the run's sleep line, written two minutes after the login stop, named
  Codex's reset as the wake time and a recheck for Claude 30 minutes after the stop.
- **Suggestion:** wake for a login stop's next host check, which costs no quota.

### 13. Repeated usage reads with an expired login got the usage endpoint rate limited for an hour

- **Kind:** slow
- **What happened:** after many reads with an expired token (from `doctor`,
  `plan` and the runs, one every two minutes), the usage endpoint answered 429 with
  `retry-after: 3600`, so Claude stayed stopped for another hour whatever its login did.
- **Evidence:** `[quota] claude rate limited; headers: retry-after: 3600` in the run's
  output.
- **Suggestion:** item 10's fix stops the two-minute reads while the login is expired,
  which should keep the endpoint from rate limiting; nothing more is needed unless it
  recurs.

## Security

### 14. Each sandboxed Claude agent gets the Claude access token in its environment

- **Kind:** risk
- **What happened:** toddler reads the Claude login from the Keychain on the host and
  passes the access token to the sandboxed `claude` process as `CLAUDE_CODE_OAUTH_TOKEN`.
  The agent runs model-driven commands with network access, so an agent misled by text in
  an issue or a dependency could read that variable and send the token out. The refresh
  token stays on the host, so a leaked token works only until it expires.
- **Evidence:** `buildAgent` in `src/adapters/providers/claude/index.ts`.
- **Suggestion:** document the exposure next to the Seatbelt notes, and look at whether
  the sandbox can restrict outbound network access to the model provider's hosts.

### 15. The Claude access token is on the sandboxed shell's command line

- **Kind:** risk (fixed in a separate change)
- **What happened:** a separate review of a run found that the variable from item 14 is
  set inside the `sh -c` command that starts the sandboxed agent, so the token's value is
  part of that process's arguments. Any process on the Mac can read it from the process
  listing while a Claude stage runs, without being inside the sandbox.
- **Evidence:** the agent's shell command in the process listing during a Claude review
  of issue 188 (the value was not copied).
- **Fix:** a separate change keeps the token off sandbox command lines; the runs after it
  merged used it.

## Landing

### 16. An issue file an agent wrote landed with a number already taken, and every run stopped

- **Kind:** broken
- **What happened:** after issue 188 was retried with the check by hand moved to issue 310,
  its implementer also wrote an `adult` issue for that check and numbered it 310, the
  next free number on the branch's old base. Issue 310 had been added on the base branch
  in the meantime. Landing merged the base in and `verify` passed, so both files landed.
  The next round's tracker read then stopped the whole run:
  `Stopped: .sandcastle/specs: more than one file for issue 310`. The duplicate stops
  every run, for every spec, until someone removes it.
- **Evidence:** the run log's last lines; the files tracker read of the base branch after
  the landing, which fails with the same message, and of the fix, which reads all open
  issues.
- **What was done:** a small pull request removed the second issue 310, kept the one the
  spec and issue 188 already named, folded in its one extra detail and pointed issue
  188's evidence note at it.
- **Suggestion:** before landing, read the issue files on the merged result and treat a
  duplicate number as a merge fix round. A duplicate could also stop only the issues that
  share the number, not the whole run. The issue template could tell agents to take the
  next free number on the current base branch, not their own branch.

### 17. A request that merged as a run stopped stays `landing` in the run state for good

- **Kind:** broken (minor)
- **What happened:** issue 188's pull request merged while the run was polling it, and the
  run stopped on the duplicate issue file a few minutes later (item 16), before it
  recorded the landing. The merge also marked issue 188's file `status: closed`. Later
  runs visit a waiting landing only through the open issues they read, so they never
  looked at 188 again: its job still says `landing`, and no run summary counts it as
  landed. Issue 192, which waits for 188, is not held up, because blockers are read from
  the issue files.
- **Evidence:** `.sandcastle/state.json` after two later runs, where issues 189 and 190
  read `landed` and 188 still reads `landing` with its merged pull request.
- **Suggestion:** at the start of a run, check every `approved` or `landing` job whose
  issue is closed against its request, and record it as landed when the request merged.

## Outcome

- Issues 187 to 193 landed through toddler's own pull requests, each merged by GitHub
  auto-merge: 187 (#95), 188 (#106), 189 (#108), 190 (#109), 191 (#110), 192 (#112) and
  193 (#114). The same runs went on to issue 300 (#111) and issue 200 (#113) once they
  were unblocked.
- Issue 310, the check by hand of issue 188 on a real Mac, is an `adult` issue left for a
  person.
- Issues 190, 200 and 300 were approved on their first review; 187, 189, 191 and 192
  took two or three. Issue 188 took fifteen review sessions over several runs and a
  retry (items 6 to 8). Issue 193 took five, each earlier one finding a different real
  problem, the last after a merge fix round because issue 200 landed first.
- Codex's five-hour window ran out early (item 9), so Claude did every stage after that,
  once its login renewal worked (items 10 and 11).

## Fixes made during the runs

- **In this pull request:** a usage read refused with HTTP 401 now stops Claude for its
  login instead of marking its quota unverified (item 10); the host login check fails an
  expired login unless a renewal moved its expiry (item 11); an expired login is renewed
  with one minimal print-mode request (item 11). Each has a test that fails without it.
- **In separate pull requests:** issue 188's check by hand moved into `adult` issue 310
  (#104, item 6); the Claude access token was moved off sandbox command lines (#105,
  item 15); the second issue 310 was removed (#107, item 16).
- **By restarting the run:** issue 188 after its review limit, so it was retried with its
  current text (item 7).
