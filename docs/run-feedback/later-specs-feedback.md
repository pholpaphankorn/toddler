# Feedback from running toddler on specs 15, 21 and 18

This file was drafted by the earlier run that worked on TODD-22 and handed over to the run
that followed it. The draft's own closing section, which listed the fixes made during those
runs, was not included in the hand-over, so the fixes are not recorded here. Items 1 to 6 are
as the draft wrote them.

## Quota and logins

### 1. A revoked Claude login lifted its own login stop every two minutes

- **Kind:** broken
- **What happened:** the stored Claude login was revoked hours before it would expire.
  `claude auth status` still passed and the stored expiry was hours away, so the host
  login check passed on every quota-read recheck. Each time the stop lifted, the next
  usage read got HTTP 401 and stopped Claude again. Claude stages started in between
  failed with "OAuth token revoked. Please log in again".
- **Evidence:** the run log shows `[login] claude stop lifted` followed by
  `[login] claude stopped: login expired; run claude auth login` six times in a row,
  two minutes apart.
- **Suggestion:** keep the stop until the stored login is a different one. Done in this
  round of fixes (see the end).

### 2. The repeated usage reads got the usage endpoint rate limited for an hour again

- **Kind:** slow
- **What happened:** item 13 of the spec 14 feedback recurred with a different cause:
  the reads of item 1, about one every two minutes, ended in HTTP 429 with
  `retry-after: 3600`. Claude's quota stayed unverified for the hour.
- **Evidence:** run log: `[quota] claude rate limited; headers: retry-after: 3600`, then
  `claude stopped: rate limited reading subscription usage, retrying at` an hour later.
- **Suggestion:** item 1's fix removes this cause. A read refused with 401 could also set
  the same shared back-off as a 429, so no run reads again until a login change.

### 3. A login stop says "login expired" when the login was revoked

- **Kind:** confusing
- **What happened:** every login stop reads `login expired; run claude auth login`, both
  for an expired access token and for one the usage endpoint or an agent refused while
  it still had hours left. The message also does not say which login toddler reads (the
  Claude Code login in the Keychain), so a sign-in made somewhere else, such as in
  another app or a shell with `CLAUDE_CONFIG_DIR` set, did not help and nothing said why.
- **Evidence:** run log lines above; the stored login's expiry did not change after a
  sign-in made outside the Claude Code command line.
- **Suggestion:** name the cause and the source: "the Claude Code login in the Keychain
  was refused (HTTP 401); run `claude auth login` in a shell without `CLAUDE_CONFIG_DIR`".

## Stages

### 4. A Codex cut-off failed six stages in about 30 seconds and sent issue 305 to needs attention

- **Kind:** broken
- **What happened:** Codex stopped allowing ordinary usage partway through issue 305's
  review. The review stage exited with code 1, and toddler started the same stage again
  at once, five more times, each exiting with code 1 about six seconds after it started.
  The sixth failure reached `maxFailedStages`, so issue 305 needed attention. The quota
  read that showed `provider reports ordinary usage not allowed` came only on the next
  two-minute timer, after the issue was already failed.
- **Evidence:** run log: six `[issue #305] review: codex` starts, then
  `[issue #305] needs attention (stage-failed): codex exited with code 1`, then
  `[quota] codex stopped: provider reports ordinary usage not allowed`. Five stage logs
  of 475 bytes each, six seconds apart.
- **Suggestion:** before charging a plain stage failure, wait for a quota reading taken
  after the failure (or treat an exit with no agent output as a possible limit), so a
  provider cut-off hands the issue over instead of using up its failure budget. A new
  run retries the issue, which is how it was recovered here.

### 5. A Codex stage that exits with no output leaves nothing to tell why

- **Kind:** missing
- **What happened:** the five quick failures of item 4 have nothing in their stage logs
  after `Agent started`, and the run log says only `codex exited with code 1:` with an
  empty reason. Only the later quota read showed the cause.
- **Evidence:** the five 475-byte stage logs.
- **Suggestion:** keep the agent's standard error in the stage log, and say so in the
  reason when it is empty ("no output from codex").

## Tests

### 6. One agent-stop test failed once in the full suite and passed alone

- **Kind:** broken (intermittent)
- **What happened:** while checking a fix, `the sweep kills an agent that ignores its
signal past the grace period and spares host processes` failed once in a full
  `npm test` run (`agent stopped on its own`), with 612 of 613 tests passing. It then
  passed 15 times in a row on its own. Its file does not import the code that changed.
- **Evidence:** one full-suite run and fifteen single runs.
- **Suggestion:** not diagnosed. The test asserts the agent's child is still alive right
  after `stopAgent`, which ends with a SIGKILL to the agent's whole process group; that
  assertion may depend on timing.
