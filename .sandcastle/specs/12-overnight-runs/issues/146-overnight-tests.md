---
title: How the overnight tests are built: Runner scenario tests and a fake-agent smoke run
labels: [wayfinder:grilling, adult]
blocked_by: [141]
parent: 12
status: closed
assignee: phol
---
## Question

Settled while charting: both (A) Runner-level scenario tests in `npm test` and (C) one fake-agent smoke run of the real CLI. Decide their shape:

- **(A)**: reuse the `workflow.test.ts` fixture or a new `tests/overnight.test.ts`; how a scenario injects a failure (a fake sandcastle that misbehaves, a fake forge that fails N times); what each asserts (the run's `RunOutcome`, issues landed, nothing parked that shouldn't be).
- **(C)**: the fake agent CLI (a script standing in for `claude`/`codex` that forgets to commit, exits 1, goes quiet, prints a limit line, or does the work), the flaky fake `gh`, the throwaway repo and its issues, how it is started (`npm run smoke:overnight`?), how long it may take, and whether it runs in CI or only by hand.
- The scenario list: brainstorm it here from the failure audit; the behaviour tickets fill in what each scenario must end with.

## Answer

Grilled with phol, 2026-12-09.

**Scenario tests (A), Runner level, in `npm test`**
- A new `tests/overnight.test.ts`. `fixture`, `realStage`, `scripted` and the fakes move out of `workflow.test.ts` into a shared `tests/runner-fixture.ts` that both files import.
- **Injecting a failure.** Each scenario has three parts:
  - The real `Stage` (through `realStage`) runs over a fake sandcastle that misbehaves, so the after-stage checks run for real. The agent forgets to commit, exits 1, or prints a login or limit line.
  - Forge, tracker and git calls are scripted: "fail N times with offline / rate-limit / auth / unknown, then succeed".
  - The fixture's fake clock makes the 5-min offline checks and the 1-h backoff instant.
- **What a scenario checks.** Only what can be seen from outside: the `RunOutcome`, each issue's final job status, and the waits taken wherever a behaviour names a number. No checks on logs or internal call order.
- **Scenarios:**
  1. A fill-pass `git fetch` / `gh pr list` fails offline. The run idles, then lands everything.
  2. The forge returns a rate limit. The run sleeps until the reset and carries on.
  3. A forge error that is neither offline nor a rate limit keeps coming back. The run backs off and ends after 1 h. An auth error ends the run at once.
  4. The implementer forgets to commit, or the formatter or verify fails once. The stage goes back to the agent and the issue lands.
  5. A stage fails 6 times in a row. That issue alone needs attention and the others land.
  6. The login scenarios of [A local login that expires or fails to renew mid-run](145-login-expiry-mid-run.md), its list 1–6.
  7. The forge truly refuses a request (`refused`). That issue alone is parked.
- **Placeholder tests**, each named after an open ticket and filled in when that ticket is resolved: [Waits that never end](147-waits-that-never-end.md), [A run that dies or is killed](148-dead-run-leftovers.md), [How often toddler polls outside servers](150-polling-margins.md), [What toddler cleans up after an issue](152-cleanup-after-issues.md), [Uncommitted changes on the checked-out base branch](153-uncommitted-changes-on-base.md).

**Fake-agent smoke run (C)**
- `npm run smoke:overnight`, by hand on a Mac only: Seatbelt needs macOS and there is no CI. Run it before a release or after a change to the run loop. Target: under 5 minutes.
- **Fake agent.** One Node script in a temp `bin/`, first on PATH, installed as both `claude` and `codex`. It answers `--version`, `login status`, `claude auth status` and agent runs. A marker in each issue body picks its behaviour (`smoke: do-work | forget-commit | exit-1 | limit-line | login-401`). A misbehaving marker misbehaves on the first call only, then does the work. For its output it replays one short stream per CLI, recorded by hand once into `tests/fixtures/streams/` (Claude `stream-json`, Codex `exec --json`), with its own edit and commit added.
- **Both providers, faked.** `CLAUDE_USAGE_COMMAND` / `CODEX_USAGE_COMMAND` point at a fake usage script.
- **Your real logins are never touched.** The run gets a temp `HOME`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME` with fake credentials. Production change: toddler skips the Keychain read when `CLAUDE_CONFIG_DIR` is set (today the Keychain comes first).
- **No fake `gh`** (changed from what was settled at charting). `forge: none` plus the files tracker. Origin is a local bare repo behind a `git` wrapper that fails the first `fetch` and the first `push`. Forge flakiness is covered in (A).
- **Throwaway repo.** A temp dir with one file, `verify` along the lines of `test -f done.txt`, and no `install`. Issues:
  1. `do-work`
  2. `forget-commit`
  3. `exit-1`
  4. `limit-line`: the other provider picks it up
  5. `login-401`: lands after one renewal and one retry
  6. `do-work`, `blocked_by` 1
- `quiet` is left out: sandcastle's real 600 s idle timeout belongs to [Waits that never end](147-waits-that-never-end.md). The offline idle and backoff timing stay in (A). Nothing shrinks waits in production code just for the smoke run.
- **What it checks:**
  - It exits 0 with the backlog done.
  - Every issue file is `status: closed`.
  - The bare origin's `main` has each issue's commit.
  - A run log exists under `.sandcastle/logs/`.
  - Later: no leftover worktree, once [What toddler cleans up after an issue](152-cleanup-after-issues.md) is resolved.

**Split into toddler issues**
1. The shared `tests/runner-fixture.ts` is its own first issue.
2. Each behaviour-fix issue brings its own scenario tests, red first.
3. The smoke run (fake agent, flaky origin, recorded streams, the `CLAUDE_CONFIG_DIR` Keychain skip) is one issue, `blocked_by` the fixes it exercises.
