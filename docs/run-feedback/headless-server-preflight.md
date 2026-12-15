# Feedback from running toddler on the headless server issues: preflight

toddler ran its own queue of issues 311 to 328 and the open toddler issues 203 and 305, from a
separate checkout of main on a Mac. This file records what the first preflight got wrong:
`toddler doctor` and `toddler plan`, before any stage ran. Each item has a kind (broken,
confusing, slow or missing), what happened, the evidence, and a suggestion. Later runs add
their own sections.

## Doctor and plan

### 1. A Claude login error names `toddler setup` when the cause is `CLAUDE_CONFIG_DIR`

- **Kind:** confusing
- **What happened:** the runs started from an agent tool's shell, which sets `CLAUDE_CONFIG_DIR`
  to a folder with no Claude credentials. Doctor printed `FAIL claude login: Claude subscription
login unavailable; run toddler setup`, and `FAIL claude quota` with the same text. Run again
  with that variable unset, doctor printed `OK claude login: subscription credentials available`.
  toddler skips the Keychain while the variable is set, so the failure was about the folder, not
  the login, but neither message says so. This repeats item 1 of the spec 14 feedback.
- **Evidence:** `toddler doctor` output before and after `env -u CLAUDE_CONFIG_DIR`.
- **Suggestion:** name where toddler looked: "no Claude login in `$CLAUDE_CONFIG_DIR` (the
  Keychain is not read while it is set)".

### 2. A revoked Claude login reads as a rate limit

- **Kind:** confusing
- **What happened:** with the host login in use, doctor printed `OK claude login: subscription
credentials available (not displayed)` and then `FAIL claude quota: rate limited, retry in 667 s`.
  `toddler plan` said `claude stopped: rate limited reading subscription usage, retrying at
21:58`. The Claude login was revoked (the captain reported it), and nothing
  in doctor or plan says so. The stop reads as a quota wait that lifts on its own.
- **Evidence:** the two doctor lines and the plan stop line above; the earlier run in the same
  shell printed `login unavailable` for the same account.
- **Suggestion:** when the usage read is refused with a credentials error, say "Claude login
  revoked or expired; run toddler setup" and keep the rate-limit wait for real rate limits. The
  login row should not say OK while the usage read cannot authenticate.

### 3. Doctor shows an exhausted quota as OK

- **Kind:** confusing
- **What happened:** `OK codex quota: five-hour: 0% remaining, resets ...; weekly: 42% remaining`.
  The same run's plan stopped codex with `provider reports ordinary usage not allowed`. A row that
  reads 0% remaining passes, so the doctor's status and the plan disagree.
- **Evidence:** doctor and plan output from the same run.
- **Suggestion:** mark a quota row FAIL or WARN when a window is at 0% remaining, with its reset
  time.

### 4. The sleep time in plan does not match the resets it lists

- **Kind:** confusing
- **What happened:** plan printed `Would sleep until 21:31 (codex: reset 00:53; claude: reset
21:57)`. Neither provider resets before 21:57, so the wake time is neither reset. The line does
  not say what the earlier wake is for.
- **Evidence:** the last line of `toddler plan` output at about 21:00 local time.
- **Suggestion:** name the wake reason, for example "wakes to re-read Claude usage at 21:31; Codex
  resets 00:53".

### 5. No way to run a subset of the open issues

- **Kind:** missing
- **What happened:** the captain asked for issues 311 to 328 only. Plan and run take every open
  toddler issue, and the first two in the queue were 203 and 305 from specs 15 and 21. The
  issue files are read from the default branch, so an uncommitted label change in a checkout is
  ignored, and `toddler run` has no issue filter. The only way to scope a run is to change main.
- **Evidence:** `toddler plan` queue listing before and after the uncommitted label edit; the
  edit made no difference to the plan.
- **Suggestion:** add `toddler run --issues 311-328` (or `--issue <n>`, repeatable), which
  filters the queue and says it did so in the plan and the run log.

## Outcome

The queue was not run before this file was written. The run is waiting on a provider: Codex
resets at 00:53 Bangkok, and the Claude login waits for the captain's sign-in (TODD-38). The run
log, and the results of each issue, will be added here when the run ends.
