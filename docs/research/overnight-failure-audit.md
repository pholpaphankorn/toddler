# How an unattended `toddler run` ends early, parks an issue, or hangs today

Research for [ticket 141](../../.sandcastle/specs/12-overnight-runs/issues/141-failure-audit.md) (spec 12, overnight runs). Researched 2026-12-07.

Question: every path by which an unattended `toddler run` today (a) **ends** before the backlog is done, (b) **parks** an issue as needs attention, or (c) **hangs**, meaning it stops making progress without ending. For each: where it is thrown or reached, what triggers it in practice, whether an agent or toddler could get past it without phol, and how a test could inject it.

Method: a code read of `src/` at `c7998a0` (no `src/` change up to `main` at `d126df6`) and of `@ai-hero/sandcastle` **0.14.0** as installed (`node_modules/@ai-hero/sandcastle/dist`). Nothing was run. Earlier research is cited where it supplies provider facts: [claude-login-facts.md](claude-login-facts.md), [codex-login-facts.md](codex-login-facts.md). The project config is `.sandcastle/config.json`: `forge: github`, `issues: files`, `install: npm ci`, `format: npm run format`, `verify: npm run format:check && npm test`, and the defaults `autoMerge: true`, `pollIntervalMs: 120_000`, `landingPollSeconds: 60`, `maxReviewRounds: 10`, `maxMergeFixRounds: 10` (`src/config.ts:25-40`). Likelihoods are judged for that config.

Legend: **[code]** read in the source at the cited line. **[inferred]** follows from the code but was not run. **[doc]** from an earlier research note, which cites its own primary sources.

Test kinds (from the [map](../../.sandcastle/specs/12-overnight-runs/spec.md)): **A** = a Runner-level scenario test in `npm test`, using the `fixture()` in `tests/workflow.test.ts:1210-1300` (fake forge, tracker, stage, quotas and clock). **C** = the fake-agent smoke run: the real CLI, real git and sandboxes, a scripted agent CLI and a flaky fake `gh`.

---

## How errors move today (the frame for everything below)

- **[code]** `Runner.attend` (`src/runner.ts:408-453`) wraps each issue's stages (`work`, `runner.ts:306`) and its landing (`land`, `runner.ts:155`). It **parks** on any error, setting `job.attention` with reason `AttentionError.reason`, else `"refused"` when a non-`StageFailure` message matches `/rejected|denied|refused|permission|access needed/i`, else `"stage-failed"` (`runner.ts:432-448`). It **rethrows** only `RankingError` (`:423-427`) and `HostError` (`:429`).
- **[code]** A parked issue is skipped for the rest of the run: `candidates()` drops any job with `attention.at >= this.started` (`runner.ts:197-198`). The next run retries it, and `attend` clears the attention and resets the capped counter (`runner.ts:414-420`). So a park lasts **the rest of the night**, and the issues it blocks wait with it (`runner.ts:208-213`).
- **[code]** Stage failures are never retried inside a run. In `work`, a failed stage retries only when its provider has **become unavailable** (`runner.ts:339-342`, `:367-369`). Otherwise the error goes to `attend` and the issue is parked.
- **[code]** The run **ends** on anything that reaches `run`'s catch (`runner.ts:584-591`) as `stop: host-error`, and `main.ts:341-343` exits 1. Two routes lead there: an error thrown by `fill()` itself (`runner.ts:534`), or any rejected promise passed to `track` (`runner.ts:522-529`), which is re-thrown on the next pass (`runner.ts:535`). Because `attend` swallows everything except `HostError`/`RankingError`, the second route carries only those two, **plus anything `work` throws before it enters `attend`** (`runner.ts:280-296`).
- **[code]** On that end, in-flight stages are **not** cancelled. `interrupted = true` aborts only `this.stopping`, which landing waits and sleeps listen to, not the stage reservations. Only a `RankingError` also calls `scheduler.stop()` (`runner.ts:587-590`). The run returns once every in-flight stage has finished on its own (`runner.ts:590`).

---

## (a) Paths that end the run

### A1. A forge or tracker call in `fill()` fails: run ends as host-error. Likelihood: HIGH

- **Where [code]:** `fill()` runs on every pass of the run loop (`runner.ts:534`), outside any `attend`:
  - `forge.base(baseBranch)` (`runner.ts:487`). On GitHub it runs `git fetch <remote> <branch>` through the raw command (`forge.ts:316`). GitLab: `forge.ts:749`. Its errors are plain `Error`s, not `HostError`s, but they end the run anyway because they come out of `fill`.
  - `candidates()` (`runner.ts:493`, `:189-217`): `tracker.issues()` (`:190`); `forge.hasRequest(branch)` for **every listed issue without a job** (`:203-207`), which on GitHub is `gh pr list` (`forge.ts:179-195`); and `tracker.blocked()` per issue (`:209`), which on the GitHub tracker is a `gh api` per issue (`forge.ts:243-253`).
  - `scheduler.refresh()` (`runner.ts:488`) cannot throw. `Quotas.refresh` catches each provider's failure (`quota.ts:322-347`).
- **What triggers it:** any one failure of those calls. Every host command has a **30 s timeout** (`process.ts:18`), so a slow fetch counts too. Other triggers: a network drop, DNS failure after a wake, a GitHub 5xx or rate limit, a `gh` auth blip, or unparseable JSON (`JSON.parse` at `forge.ts:180`, `:225`). With the files tracker, `FilesTracker.issues()` also throws on a malformed or duplicate issue file (`tracker.ts:56-59`, `:207-229`). It reads phol's checkout, and a landed change or phol editing specs can introduce one.
- **How often [inferred]:** the loop calls `fill` after every slot or landing event, and at least every `pollIntervalMs` (120 s) while a reservation is held (`scheduler.ts:213-217`, `runner.ts:563-582`). A night with stages running therefore makes **hundreds of `git fetch` calls plus one `gh pr list` per unstarted issue per pass**. A single failure ends the run. This matches the map's "strongest suspect" for what phol saw.
- **Could it be got past without phol?** Yes. All of these are transient, and retrying on the next pass would succeed.
- **Inject:** **A**: `runner.forge.base`, `runner.forge.hasRequest` or `runner.tracker.issues` throws once on the Nth call, and the test checks that the run keeps going. No current test covers this; `tests/workflow.test.ts:418-433` covers only `deliver` throwing inside landing. **C**: the flaky fake `gh` fails `pr list` once, and a fake remote or `GIT_SSH_COMMAND` makes one `git fetch` fail or sleep for more than 30 s.

### A2. `HostError` from host git: run ends. Likelihood: LOW-MEDIUM

- **Where [code]:** `Stage.git` (`stage.ts:90-98`) and `Runner.git` (`runner.ts:163-171`) turn every host git failure into a `HostError`. The one exception is exit 1 of `merge-base`. `attend` rethrows it and the run ends. Reached from:
  - In a stage, run in the agent's worktree: `branch --show-current` (`stage.ts:148`, `:213`), `rev-parse HEAD` (`:177`, `:212`, `:267`), `status --porcelain` (`:215`, `:261`), `rev-list` (`:245`), `add -A`/`commit` after the formatter (`:262-266`), and any `merge-base` exit other than 1 (`:224-229`, `:254`).
  - In a merge fix review prompt: `git log -p --remerge-diff` (`runner.ts:363`).
  - In landing, through `deps.git` = `runner.git`: `rev-parse job.branch` (`landing.ts:239`), `rev-parse <base ref>` (`:107`, `:247`), `merge-base` (`:270`), `rev-list`/`merge-tree`/`rev-parse ^{tree}` in `prove` (`:292-299`), and `worktree add`/`worktree remove` around the host merge (`:321`, `:344`).
  - `Landing.close` turns **any** non-`CloseRefused` tracker error into a `HostError` (`landing.ts:278-287`). With the files tracker that covers `git worktree add`, `git commit` and `rev-parse` in `FilesTracker.close` (`tracker.ts:132-160`).
  - **Not** a `HostError`: `merge --ff-only`/`merge --no-commit` for a merge fix (`stage.ts:152-175`) and `git merge` in a landing merge (`landing.ts:323-341`). These use the raw command and park instead.
- **What triggers it [inferred]:** the agent runs with full write access to its worktree. If it deletes or rewrites the worktree's `.git` file, or leaves a `.git/worktrees/<name>/index.lock` behind (for example when `sweepSandbox` SIGKILLs a `git` process, `agents.ts:93-137`), the next host `git status` in that worktree fails, and **one agent's mistake ends the whole run**. Other triggers: a disk-full write, a branch deleted by hand, or a `git worktree add` collision in a temp directory.
- **Could it be got past without phol?** Often yes. A broken worktree belongs to one issue and could park that issue instead. Real host faults (disk full, a corrupt repo) do need phol.
- **Inject:** **A**: the fixture's `git` command throws for one `args` pattern (for example `["status","--porcelain"]`), or the fake `StageRunner.run` throws `new HostError(...)`. **C**: the scripted agent runs `rm .git` or `touch "$(git rev-parse --git-dir)/index.lock"` in its worktree.

### A3. `RankingError`: run ends. Likelihood: LOW

- **Where [code]:** the ranker wrapper throws `RankingError` when a ranker throws or returns anything other than a permutation (`policy.ts:38-58`). It is reached from `Scheduler.pick`, through `ranked` (`scheduler.ts:126`, `:247-259`), and only when there are **two or more** candidates. From `fillPass` it is rethrown after the reservations are released (`fill.ts:87-90`), so `fill` throws and the run ends. From `work`'s `reserve` (`runner.ts:302`) it reaches `attend`, which sets interrupted, stops the quotas and rethrows (`runner.ts:423-427`). The run's catch stops the scheduler again (`:588`).
- **What triggers it:** only a buggy project ranker. The built-in rankers are pure sorts of their input (`rankers/balanced.ts`), and phol's config uses a built-in one.
- **Got past?** No. A broken ranker is a config bug, so ending the run is defensible.
- **Inject:** **A**: `new Runner({ ranker: () => { throw ... } })` with two available providers.

### A4. The process dies or exits outside `run`. Likelihood: CONDITIONAL (it follows other faults)

- **Unhandled rejections [code]:** toddler installs no `unhandledRejection` or `uncaughtException` handler (no match in `src/`). Node's default for an unhandled rejection is to exit. No toddler code path that leaves a rejection unhandled was found: every stage and landing promise goes through `track` (`runner.ts:522-529`), `Landing.serial` always releases (`landing.ts:220-230`), and `codexRpc` handles stdin and child errors (`providers/codex.ts:109-115`). The remaining risk is a stray rejection inside sandcastle or Effect, which a read cannot rule out. **Inject:** only **C** can find these.
- **`main()` rejections [code]:** `main().catch` prints only `error.message` (no stack) and sets exit code 1 (`main.ts:352-355`). Every startup check sends errors this way, including the dirty repo (`:299-303`), the push remote (`:304`), the lock (`:308-314`) and `forge.base()` (`:329`, a network call).
- **Signals [code]:** the first SIGINT/SIGTERM is graceful (`main.ts:319-325`), and a second one calls `process.exit(130)` (`:320`). Sandcastle installs its own SIGINT/SIGTERM handler that tears down and calls `process.exit(1)` (`sandcastle dist/chunk-EXYXBRCX.js:19-23`, attached by `registerShutdown`, `:42-45`). Toddler strips that handler **right after** each `createSandbox` returns (`stage.ts:125`, `:306`; `agents.ts:82-88`). A signal that arrives **during** `createSandbox`, which includes worktree creation and the sandbox start, therefore exits through sandcastle's handler without toddler's cleanup **[inferred]**.
- **SIGHUP, SIGKILL, OOM, power loss [code + inferred]:** no handler exists for SIGHUP. Node's default ends the process, as it does for closing the terminal that runs `toddler run`, and the `exit` event does not fire on a signal death. The lock cleanup is an `exit` listener (`main.ts:316-317`), so **`.sandcastle/runner.lock` is left behind** (see A6).
- **Got past?** A terminal close can be avoided by how phol launches the run. A death from a signal cannot be survived without a supervisor, which the map rules out.
- **Inject:** **C**: send SIGHUP to the CLI mid-run, then check for the lock and the next run's behaviour. SIGTERM can be sent while the scripted agent's `createSandbox` is slow.

### A5. Ending by design while work remains. Likelihood: HIGH (expected behaviour, listed for completeness)

- **[code]** The run stops with `no-available-issues` when nothing is busy and no stage was held by quota (`runner.ts:536-546`, `scheduler.ts:141-146`). That includes cases where every remaining issue is parked this run (`runner.ts:198`), blocked by a parked or unlanded issue (`:208-213`), on hold or adult (`fill.ts:52`), or **has a request but no job**. That last case is skipped silently, even when the request is closed (`runner.ts:202-207`). The stop is `no-provider-quota` when no provider is available and `wakePlan` is empty (`runner.ts:541-545`), for example when every provider was locked at startup for a missing login (`main.ts:330-337`, `quota.ts:295-298`; `wakePlan` skips permanent stops, `scheduler.ts:196`).
- **Got past?** Parks that an agent could resolve are the subject of (b). The silently skipped "request but no job" case needs phol.
- **Inject:** **A**: already covered for the plain cases (`tests/workflow.test.ts:418-433`).

### A6. A stale lock or an unclean repo blocks the _next_ run. Likelihood: MEDIUM after any crash

- **[code]** `open(lockPath, "wx")` fails when `.sandcastle/runner.lock` exists, and the run refuses with "Runner lock exists…" (`main.ts:306-314`). The lock is removed in `finally` (`:345-350`) or on `exit` (`:316-317`), but not on SIGKILL, power loss or SIGHUP (A4). It records the PID (`:328`) but nothing checks whether that PID is alive.
- **[code]** The run also refuses to start on a dirty checkout (`main.ts:299-303`). `.sandcastle/.gitignore` covers `logs/`, `worktrees/`, `state.json(.tmp)` and `runner.lock` (`main.ts:117`), so toddler's own files do not trip it. A half-finished host operation in phol's checkout could. With the GitHub forge, though, toddler does its host merges and closes in temp worktrees (`landing.ts:318-347`, `tracker.ts:132-160`), not in phol's checkout.
- **Got past?** Yes for the lock: toddler could check whether the PID is alive. That fix is not decided here.
- **Inject:** **C**: SIGKILL the CLI, then start it again.

### A7. Errors that escape `attend`'s own catch. Likelihood: LOW

- **[code]** `attend` persists the attention through `store.persist` → `saveState` → `writeFileSync`/`renameSync` (`jobs.ts:58-63`, `:90-93`). A throw there (disk full, permissions) leaves the catch and ends the run through `track`. The same applies to every `persist` call.
- **[code]** In `work`, the job is created **before** `attend` (`runner.ts:280-296`): `git rev-parse <base ref>` (a `HostError` on failure) and `forge.base` when there is no `baseRef`. `fill` always passes `base.ref` (`runner.ts:502`), so in practice this is only the `rev-parse`.
- **Inject:** **A**: `save: () => { throw ... }` on the Nth call.

### `landing.recheck()`: it does _not_ end the run

- **[code]** The map lists `landing.recheck()` among the errors that end the run. It does not. It returns early with `autoMerge` on (phol's config), and otherwise catches and logs each job's poll failure (`landing.ts:58-82`). Only a `persist` throw (A7) gets out.

---

## (b) Paths that park an issue

All of these park through `attend` (`runner.ts:430-450`), and the issue is then skipped for the rest of the run (`runner.ts:198`). "Agent-fixable" means a stage given the failure could plausibly fix it. "Transient" means a plain retry would plausibly pass.

### B1. Sandbox create, install and setup (a stage's first minute). Likelihood: MEDIUM

| Path                     | Where [code]                                                                                                          | Trigger in practice                                                                                                                                                                                                                                                                        | Got past?                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| `createSandbox` fails    | `stage.ts:119-124` → sandcastle `createSandbox` (`dist/index.js:2314-2362`)                                           | `WorktreeError` when the branch is checked out in an **unmanaged** worktree, such as phol's own checkout on `toddler/local-N` (`dist/chunk-G2R53CVZ.js:704-716`); `WorktreeTimeoutError` after 30 s of `git worktree add` or prune (`:578`, `:766-776`, `:855-865`); seatbelt start errors | Transient ones: retry. Checkout collision: phol       |
| Install fails            | `stage.ts:129-133` (also `verify`, `:308-312`)                                                                        | `npm ci` network or registry blip, or a lockfile the agent broke on an earlier round                                                                                                                                                                                                       | Transient: retry. Broken lockfile: agent-fixable      |
| Login read throws        | `stage.ts:136` → `buildAgent` → `readLogin` (`providers/claude.ts:57-61`, `:122`; `providers/codex.ts:69-79`, `:167`) | Keychain read timeout (5 s, `claude.ts:67`), or `auth.json` missing or unreadable                                                                                                                                                                                                          | Usually transient. Otherwise a login problem (see B6) |
| Setup command fails      | `stage.ts:138-143`                                                                                                    | Skill links or writing Codex `auth.json` inside the sandbox                                                                                                                                                                                                                                | Rare. Retry                                           |
| Wrong branch in worktree | `stage.ts:148-149`                                                                                                    | A **reused** preserved worktree (B7) whose HEAD an agent left detached or switched                                                                                                                                                                                                         | Agent-fixable, or toddler could reset it              |
| Merge fix setup fails    | `stage.ts:161-175` (raw `gitCommand`, not `HostError`)                                                                | `merge --ff-only` to `mergeFix.from` fails, or `merge --no-commit` exits other than 1                                                                                                                                                                                                      | Rare                                                  |

**Inject:** **A**: the fake `StageRunner.run` throws `StageFailure("Sandbox install failed: npm ci")` once, then succeeds. **C**: a scripted install command that fails on its first call (for example `install: "test -f /tmp/x || (touch /tmp/x; exit 1)"`), and a pre-made `git worktree` on the issue branch outside `.sandcastle/worktrees`.

### B2. The agent session itself. Likelihood: HIGH

- **Where [code]:** `sandbox.run` (`stage.ts:186-210`) wraps every error as a `StageFailure` with the log and any limit signal.
- **Triggers [code, sandcastle]:**
  - **Idle timeout**: no output line for `idleTimeoutSeconds`, 600 s by default, which toddler leaves unchanged (`dist/index.js:392`, `:395`, `:264-277`). The timer resets on **every** stream line (`:302-335`), so only true silence trips it. A tool call that runs for more than 10 minutes without output does: a long test suite, a hung `npm install` inside the agent, or a stuck network fetch. **[inferred]**: libuv timers do not advance while the Mac sleeps, so a sleep alone should not trip it.
  - **Completion timeout**: 60 s after the completion signal `<promise>COMPLETE</promise>` appears (`dist/index.js:251-262`, `:391`, `:393`). No toddler prompt or source contains that signal, so **this path is never reached** in toddler.
  - **Agent exits non-zero, or the stream reports an error**: `AgentError` (`dist/index.js:339-361`). In practice this is an API 5xx or overload, a network drop mid-stream, or a **401 from an expired token** (B6).
  - **Abort**: when a quota stop aborts the reservation (`scheduler.ts:76-83`), the stage fails, `Runner.stage` refreshes, the provider is unavailable, and `work` retries the job on the other provider (`runner.ts:340-341`). This does **not** park.
- **What happens next [code]:** `Runner.stage` either stops the provider for a detected limit or refreshes the quotas (`runner.ts:230-236`). If the provider is still available, the issue is **parked** (`runner.ts:342`).
- **Got past?** Idle timeout: yes, by retrying or raising the limit. API and network errors: yes, they are transient.
- **Inject:** **A**: the fake stage throws `StageFailure("Agent idle for 600 seconds…")` or `StageFailure("claude exited with code 1: … 529 overloaded")` once. **C**: a scripted agent that sleeps silently past a lowered `idleTimeoutSeconds` (that needs toddler to expose it), and one that exits 1 with an API-error line.

### B3. The after-stage checks in `Stage.runIn`. Likelihood: MEDIUM-HIGH (agents forget to commit)

Checks run in this order. Each is a plain `Error`, so a `StageFailure`, reason `stage-failed`:

| Check                                                                                           | Where [code]                                                       | Trigger                                                                                                                | Got past?                                           |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Branch changed                                                                                  | `stage.ts:213-214`                                                 | Agent ran `git checkout`/`switch`                                                                                      | Agent-fixable                                       |
| **Uncommitted files**                                                                           | `stage.ts:215-218`                                                 | Agent edited but did not commit (or left build artefacts not in `.gitignore`); the worktree is then **preserved** (B7) | Agent-fixable, or toddler commits them (ticket 143) |
| Reviewer modified commits                                                                       | `stage.ts:219-220`                                                 | Review agent committed                                                                                                 | Retry the review                                    |
| Merge fix dropped approved work / didn't commit the merge / dropped pushed head / octopus merge | `stage.ts:222-253`                                                 | Agent aborted or redid the host's merge, or rebased                                                                    | Agent-fixable                                       |
| Base not an ancestor                                                                            | `stage.ts:254` (exit 1 is rethrown raw, not `HostError`, `:94-95`) | Agent rebased onto, or reset to, an unrelated base                                                                     | Agent-fixable                                       |
| **No commits**                                                                                  | `stage.ts:255-256`                                                 | Implementer made no change at all (uncommitted edits hit the check above first)                                        | Agent-fixable                                       |
| Formatter failed                                                                                | `stage.ts:258-260`                                                 | `npm run format` exits non-zero (a syntax error in agent code, or a missing dependency)                                | Agent-fixable                                       |
| **Verify failed**                                                                               | `stage.ts:271-277`                                                 | `npm run format:check && npm test` fails: a real bug in the agent's code, or a **flaky test**                          | Agent-fixable, or a retry for flakes                |

**Inject:** **A**: the fake stage throws each message once, and the test checks the job is not parked and the next stage gets the failure. **C**: a scripted agent that writes a file without committing, one that does nothing, one that commits failing code, and one that checks out another branch.

### B4. Review report and review cap. Likelihood: MEDIUM (report) / LOW (cap)

- **Unparseable report [code]:** `reviewReport` needs exactly one `<sandcastle-review>{…}</sandcastle-review>` with a valid shape (`policy.ts:84-105`). Otherwise `runner.ts:373-378` throws a `StageFailure`. Triggers: the reviewer forgot the tag, printed it twice, wrote invalid JSON, approved with findings, or the stdout was cut short. **Got past?** Yes: rerun the review, or tell the reviewer what was wrong. **Inject: A**: the fake stage returns `stdout: "no verdict"`. **C**: a scripted reviewer that prints prose.
- **Review cap [code]:** after `maxReviewRounds` (10) `changes_requested` verdicts, `AttentionError("review-cap")` (`runner.ts:388-398`). Reaching it means the implementer and reviewer disagree ten times. **Got past?** Arguably this needs phol, and it is the only park the map's bar clearly keeps. **Inject: A**: the reviewer always returns `changes_requested` with `maxReviewRounds: 2`.

### B5. Landing. Likelihood: MEDIUM-HIGH on GitHub

Each path below throws inside `Landing.follow` or `deliver`, reaches `attend` through `Runner.land` (`runner.ts:150-162`), and parks:

| Path                                                  | Where [code]                                               | Trigger                                                                                                                                                                              | Got past?                                          |
| ----------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| **Push fails for any reason** → `refused`             | `forge.ts:96-104` → `landing.ts:141-142`                   | Covers **network errors and the 30 s timeout too**, not only a real rejection. The message always says "was rejected"                                                                | Transient ones: retry. A real rejection needs phol |
| Enabling auto-merge fails → `refused`                 | `forge.ts:107-116`; `enableAutoMerge` `forge.ts:543-579`   | A `gh api` or `gh pr merge` blip, or the repo has no merge method enabled                                                                                                            | Transient: retry                                   |
| `findRequest`/`openRequest` throws                    | `forge.ts:105-106`, `:418-464`                             | `gh pr list`/`create` network or 5xx                                                                                                                                                 | Transient: retry                                   |
| `forge.poll` throws                                   | `landing.ts:91-96`, `:182`; `forge.ts:333-358`             | A `gh pr list` blip during the 60 s poll loop. **Every poll of every landing job is a chance to park.** `tests/workflow.test.ts:418-433` asserts that a `"fetch failed"` error parks | Transient: retry                                   |
| `forge.base` in landing                               | `landing.ts:106`, `:246` → `git fetch`                     | Network                                                                                                                                                                              | Transient: retry                                   |
| Someone else pushed                                   | `landing.ts:112-115`                                       | A foreign head on the PR                                                                                                                                                             | Needs phol                                         |
| Branch changed after review / unproven commit         | `landing.ts:239-243`, `:309-313`                           | The branch was moved outside toddler                                                                                                                                                 | Needs phol                                         |
| `request-closed`, `review-required`, `auto-merge-off` | `landing.ts:159-173`; `forge.ts:360-361`, `:416`           | Phol closed the PR, branch protection requires a human review, or auto-merge was turned off                                                                                          | Needs phol (as designed)                           |
| Merge fix cap                                         | `landing.ts:203-207`                                       | 10 rounds of conflict, CI failure or verify failure, **including flaky CI**, which spends a round each time (`landing.ts:174-178`)                                                   | Needs phol after a real cap. Flakes waste rounds   |
| Host merge fails, not a conflict                      | `landing.ts:335-340`                                       | `git merge` fails with an exit code other than 1                                                                                                                                     | Rare                                               |
| Landing verify cannot start                           | `Stage.verify` `stage.ts:296-323` (createSandbox, install) | As in B1                                                                                                                                                                             | Transient: retry                                   |
| Tracker close refused                                 | `landing.ts:282-283`; `tracker.ts:174-179`                 | The issue file is not a regular file                                                                                                                                                 | Needs phol                                         |
| NoneForge: base checked out dirty                     | `forge.ts:1003-1008`                                       | Phol edits on the base branch (not phol's config)                                                                                                                                    | Needs phol                                         |

- **The reason is classified by regex [code]:** any non-`StageFailure` message containing "refused" or "denied" becomes reason `refused`, for example `ECONNREFUSED` or "Connection refused" from `gh` (`runner.ts:437-441`). A transient network error can therefore show up as a refusal.
- **Inject:** **A**: the fixture's `forge.poll`, `forge.deliver` or `forge.base` throws once, then works (the existing test only checks for a park). **C**: the flaky fake `gh` fails `pr list`, `pr create` or `pr merge` once, and a fake remote rejects one push.

### B6. Logins expiring. Likelihood: HIGH for Claude in a night, LOW for Codex

- **Claude facts [doc]:** the host's `claude auth login` access token lasts **about 8 hours**. The Claude Code CLI refreshes it only when that CLI runs ([claude-login-facts.md §1, §4](claude-login-facts.md)). A sandboxed Claude given `CLAUDE_CODE_OAUTH_TOKEN` never refreshes it, and fails with `401 OAuth token has expired` (same note, "What sandboxed Claude Code does…").
- **Toddler today [code]:** each stage reads the **current** Keychain access token (`providers/claude.ts:57-80`, `:122`), and so does the quota read (`:81-109`). Nothing renews it. The login is checked once, at startup (`main.ts:330-337`).
- **What happens once it expires [inferred from code]:**
  1. The quota read gets HTTP 401 → `failRead` → an **unverified** stop with `cancel: false` (`quota.ts:308-315`, `claude.ts:104-107`). No new Claude stages start, and running ones continue.
  2. A Claude stage already running with the old token fails with a 401 `AgentError` → `Runner.stage` refreshes (`runner.ts:235`) → Claude is now unavailable → `work` retries on Codex (`runner.ts:340-341`). **No park**, as long as the quota read fails too. With a working `CLAUDE_USAGE_TOKEN_COMMAND` the read succeeds, Claude stays available, and the issue **parks** as `stage-failed`.
  3. A 401 that arrives in the same refresh window as the throttled read (`quota.ts:181-191`, gap 120 s) can see a cached good reading. The provider then still looks available and the issue parks.
  4. The run continues on Codex alone. If Codex is also stopped, see C4.
- **Codex [doc]:** each sandbox gets a copy of the host `auth.json`, refresh token included (`providers/codex.ts:69-80`, `:166-167`). The first copy to refresh **rotates the token family**, and every other copy, the host's included, then fails with `refresh_token_reused` ([codex-login-facts.md §1](codex-login-facts.md)). The host access token currently lasts **about 10 days** (`.sandcastle/specs/11-improve-codebase-architecture/issues/126-check-concurrent-codex-logins.md`, Answer), so this happens rarely in any one night, but it is fatal to Codex when it does. The failure is then the same as Claude's: unverified, then C4.
- **Got past?** For Claude, toddler could renew the token by running the official CLI. Claude-login-facts §4 observed that `claude auth status --json` refreshes an expired token. Whether toddler should do that is tickets 142 and 145.
- **Inject:** **A**: the fake quotas report Claude as unverified, and the fake stage throws `StageFailure("…401 OAuth token has expired")` for Claude. Both orders should be tested: the read fails first, or the stage fails first while the cached reading is still good. **C**: a scripted agent CLI that exits with the 401 line after time T, plus a `CLAUDE_USAGE_COMMAND` override that starts failing at T (`quota.ts:196-200`).

### B7. A preserved worktree that the next stage trips on. Likelihood: LOW-MEDIUM

- **[code]** Sandcastle **preserves** a dirty worktree on close (`dist/index.js:2382-2387`). The next `createSandbox` for the same branch **reuses** it as-is, uncommitted files included, and skips the origin refresh (`dist/chunk-G2R53CVZ.js:704-712`). Toddler passes `baseBranch: job.baseSha` (`stage.ts:122`), and sandcastle ignores it on reuse.
- **Sticky case [inferred]:** a **review** stage that leaves uncommitted files parks with "review left uncommitted files" (`stage.ts:215-218`) while the job stays in `review` status. The next run's review stage reuses the same dirty worktree. Reviewer rules forbid it from committing, and `stage.ts:219` would reject a commit anyway, so the review fails the same check **every run** until phol cleans the worktree.
- **Implementation case:** the implementer is told to continue the existing changes (`runner.ts:330`), so reuse is the intended way to continue. It still costs the night, because the issue is parked until the next run.
- **Verify worktrees:** a dirty `toddler/verify-N-<sha>` worktree is preserved, and its branch delete is best effort (`stage.ts:299`, `:317-322`).
- **Inject:** **C**: a scripted reviewer that writes a file. Then run twice.

### B8. Other errors inside `attend`. Likelihood: LOW

- **[code]** `tracker.comments` (`runner.ts:307`): a `gh api` call on the GitHub tracker, `[]` on the files tracker. Also `readFile` of the prompts (`runner.ts:240-252`) and `skillLoadLine` with an unknown skill (`providers/shared.ts:3-9`).
- **[code]** A provider limit whose wording is not recognised (`claude.ts:144-162`, `codex.ts:181-211`): no `limitStop` happens, and the refresh decides. If the reading still shows quota above the threshold, the issue **parks** instead of waiting for the reset (`runner.ts:233-236`, `:340-342`).

---

## (c) Paths that hang (no progress, no end)

### C1. Landing waits forever on the forge. Likelihood: MEDIUM

- **[code]** `follow` loops while the poll returns `waiting`, sleeping `landingPollSeconds` (60 s) between polls, with no deadline (`landing.ts:119-183`, `:157-158`, `:180`). GitHub returns `waiting` while mergeability is unknown (`forge.ts:363-364`) or auto-merge is armed (`:416`). Checks still `PENDING`/`EXPECTED` or not `COMPLETED` keep it waiting (`:372-383`). A required check that never reports, a CI queue stuck for hours, or auto-merge that GitHub never fires leaves the job in landing for good.
- **Effect [code]:** a landing job counts as busy (`runner.ts:536`). The run never takes the `!busy` branch, so it **never ends**. Other slots keep working.
- **Got past?** Needs a deadline decision, which the map lists under "Not yet specified".
- **Inject:** **A**: `forge.poll` always returns `{ state: "waiting" }`, and the fake clock shows the run never ending (run it under a step budget). **C**: the fake `gh` reports a check that stays pending.

### C2. A host-run command in the sandbox with no timeout. Likelihood: LOW-MEDIUM

- **[code]** `sandbox.exec` passes straight to seatbelt's `runInSeatbelt`, which waits for `close` with **no timeout** (`dist/index.js:2121-2126`; `dist/sandboxes/seatbelt.js:332-355`, `:381-396`). Toddler calls it for install (`stage.ts:131`, `:310`), the formatter (`:259`) and verify (`:273`, `:313`), and none of these take the stage's abort signal. A test that hangs on an open handle, a watch mode, or a network wait therefore hangs the stage, and a quota stop's abort cannot end it either. In landing, verify runs inside `serial` (`landing.ts:131-133`, `:250`), so **every other landing queues behind it**.
- **[code]** By contrast, host commands are bounded (30 s, `process.ts:18`). So are sandcastle's own git steps (30 s worktree, 10 s git setup, 30 s commit collection; `dist/chunk-G2R53CVZ.js:578`, `:1988-1990`), quota reads (`quotaTimeoutMs` 12 s, `claude.ts:102`; `codexRpc` 12 s, `codex.ts:85`), and the Keychain read (5 s).
- **Got past?** Yes with a timeout. Which timeout is a decision for later.
- **Inject:** **A**: cannot reach it, because the fake `StageRunner` replaces `Stage`. A **`Stage`-level** test with a fake sandbox whose `exec` never resolves can (`tests/stage.test.ts` builds such fakes at `:150-200`). **C**: `verify: "sleep 100000"`.

### C3. An agent that keeps talking. Likelihood: LOW

- **[code]** The only limits on a session are the 600 s **silence** timeout and an abort. There is no wall-clock cap (`stage.ts:186-207`; sandcastle `maxIterations: 1`). An agent stuck in a chatty loop runs until a quota stop aborts its reservation (`scheduler.ts:76-83`), which can be hours away.
- **Inject:** **C**: a scripted agent that prints a line every minute, forever.

### C4. Sleeping forever on unverified quota. Likelihood: HIGH whenever both logins fail (B6)

- **[code]** When every provider has a stop and no stage can start, `fill` sets `heldByQuota` (`fill.ts:78-82`). The run then sleeps until `wakePlan`, which for an **unverified** stop is the fixed recheck in **30 minutes** (`scheduler.ts:14`, `:152-202`, `:186-191`). It wakes, the read fails again, and it sleeps again (`runner.ts:537-560`). Mid-run login failures never become `permanent`, because `Quotas.lock` is called only at startup (`main.ts:335`). So the run **never ends** and prints `still stopped, … usage could not be verified` every 30 minutes until phol logs in again. It does pick up again on its own once a read succeeds.
- **Same shape [code]:** a Claude usage endpoint that keeps returning 429 or 5xx for hours (`claude.ts:104-107`).
- **Inject:** **A**: the fake quotas report every provider unverified with no reading. Check that the outcome is what ticket 145 decides (today: an endless sleep under the fake clock). **C**: `CLAUDE_USAGE_COMMAND`/`CODEX_USAGE_COMMAND` overrides that exit 1.

### C5. The Mac sleeps. Likelihood: HIGH unless phol prevents it

- **[code]** Nothing in toddler keeps the machine awake: no `caffeinate` in `src/` or `scripts/`.
- **[inferred]** While the Mac sleeps, the run, its agents and every timer stop. Node's timers run on a monotonic clock that does not advance in sleep, so the 30-minute wakes and the 60 s landing polls stretch out (not verified here against libuv's darwin clock). On wake, the network is often down for a few seconds. The next `fill` call's `git fetch` or `gh` then fails, and **the run ends (A1)**. An agent whose API stream died during the sleep parks its issue (B2). The map already settles `caffeinate -is` and notes its limit: a closed lid with no external display still sleeps.
- **Inject:** **C** only, approximately: SIGSTOP the CLI and its children for a while, then SIGCONT with the fake `gh` failing for the first N seconds.

---

## Ranked by likelihood overnight (phol's config: GitHub forge, files tracker, auto-merge, both providers)

1. **A1** One transient `git fetch` or `gh pr list` failure in `fill()` ends the run (`runner.ts:487`, `:493`, `:205`; `forge.ts:316`; 30 s cap `process.ts:18`). There are hundreds of chances per night, and it fits "the process died".
2. **B6 → C4** The Claude access token expires about 8 h after it was last refreshed (`claude.ts:57-80`, `:122`; [claude-login-facts](claude-login-facts.md)). Claude goes unverified, the run carries on with Codex, and once Codex is stopped too it sleeps in 30-minute loops forever (`scheduler.ts:14`, `quota.ts:308-315`).
3. **C5** The Mac sleeps (no `caffeinate`). Waking leads to A1 or B2.
4. **B2 / B5** Transient agent-API, push and `gh` failures park issues for the rest of the night. A push network error is filed as `refused` (`forge.ts:96-104`), and so is any message containing "refused" (`runner.ts:437-441`).
5. **B3 / B4** Agent-fixable stage failures park with no retry: uncommitted files, no commits, verify or formatter failing, an unparseable verdict (`stage.ts:213-277`, `runner.ts:373-378`).
6. **B1** A flaky `npm ci` parks (`stage.ts:129-133`).
7. **C1** A landing job polls forever on CI that never finishes or auto-merge that never fires, so the run never ends (`landing.ts:157-158`, `:180`).
8. **A6** After any crash, the stale `runner.lock` blocks the next run (`main.ts:306-317`).
9. **A2** An agent breaks its worktree's git state, `HostError` ends the run (`stage.ts:90-98`, `:215`).
10. **C2** A verify or install that hangs blocks the stage and the landing queue for good (`stage.ts:131`, `:273`; `seatbelt.js:332-355`).
11. **B7** A dirty review worktree parks the same issue on every run.
12. **B5** Merge fix cap reached through flaky CI; review cap. **A3, A4, A7, C3**: rare.

## Coverage of the ticket's list

| Ticket item                                               | Section                                              |
| --------------------------------------------------------- | ---------------------------------------------------- |
| Errors out of `fill()` and `landing.recheck()`            | A1; recheck does not end the run (end of (a))        |
| `HostError` from host git                                 | A2                                                   |
| `RankingError`                                            | A3                                                   |
| Every after-stage check in `Stage.runIn`                  | B3 (merge fix checks included), B1 (merge fix setup) |
| Sandbox create, install, setup                            | B1                                                   |
| Sandcastle idle and completion timeouts                   | B2 (completion timeout never reached), C3            |
| Unparseable review report                                 | B4                                                   |
| Review and merge fix caps                                 | B4, B5                                               |
| Quota reads failing for hours                             | C4                                                   |
| Provider limits                                           | B2 (abort path), B8 (unrecognised wording)           |
| Logins expiring                                           | B6, C4                                               |
| Unhandled rejections and anything in `main.ts` that exits | A4, A6                                               |
| Preserved worktree or stale lock                          | B7, A6                                               |
| The Mac sleeping                                          | C5                                                   |
