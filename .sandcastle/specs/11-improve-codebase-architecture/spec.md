---
title: Improve codebase architecture
labels: [adult]
status: closed
---
# Improve codebase architecture

## Problem Statement

An architecture review on 2026-12-04 found six places where toddler's modules are shallow or leak across their seams. The hot spots are `runner.ts`, `workflow.test.ts`, `forge.ts`, `config.ts`, `quota.ts` and `landing.ts`. The friction phol feels:

1. **Stage** (done): every stage rule sat in a closure inside Runner, so it could only be tested by building a whole Runner, and Landing kept its own copy of verify. Stages also queued on `provider-role`, so two issues both implementing on Codex took turns.
2. **Provider** has two real adapters (Claude Code, Codex) but no seam. `provider === "codex"` branches sit in Stage, Quotas, agents, limits, skills and the CLI, and `quota.ts` mixes each provider's wire format and credentials with the provider-agnostic stop-condition engine.
3. **Forge** has three adapters, yet Runner and Landing still decide forge behaviour from `config.forge` and `config.issues`, and poll with a dummy `sha: ""` just to ask whether a request exists. The files **Tracker** lives inside `forge.ts`, and Landing builds its close commit.
4. **`toddler plan`** repeats the run's fill pass by hand (sort, readiness, admit then pick, sleep), so it can explain a schedule the run won't make. Both plan and Scheduler read five of Quotas' internal maps.
5. **Landing** takes the whole Runner and uses about fifteen of its members, so the two import each other. Landing tests build the full runner fixture, and an issue's status changes are split across Runner, Landing and `attend`.
6. **Run outcome**: `Runner.run` prints the end-of-run summary and sets `process.exitCode` itself, so run-level tests replace `console.log` and match strings.

## Solution

Each candidate gets its own grilling session (a person with an agent) that settles the shape of the deeper module: its interface, what sits behind the seam, and which tests survive. The decisions are written into this spec, and then the session breaks them into toddler-ready issues here. Candidate 1 has already been through that and is built.

| # | Candidate | Strength | Grilling issue | State |
|---|-----------|----------|----------------|-------|
| 1 | One Stage module | Strong | (grilled 2026-12-04) → [125](issues/125-remove-provider-role-queue.md), [126](issues/126-check-concurrent-codex-logins.md), [127](issues/127-stage-module.md) | built (126 open, by hand: needs a run across a Codex token refresh, next on 2026-12-14) |
| 2 | Provider seam: one adapter per provider | Strong | (grilled 2026-12-04) → [133](issues/133-provider-adapters.md), [134](issues/134-stage-agents-through-adapter.md) | built |
| 3 | Forge answers instead of callers reading config; Tracker in its own module | Strong | (grilled 2026-12-04) → [135](issues/135-callers-ask-the-forge.md), [136](issues/136-tracker-module.md) | built |
| 4 | One fill pass for `toddler run` and `toddler plan`; Quotas keeps its maps private | Worth exploring | (grilled 2026-12-04) → [137](issues/137-quotas-reading-and-stops.md), [138](issues/138-one-fill-pass.md) | built |
| 5 | Landing takes narrow collaborators, not the whole Runner | Worth exploring | (grilled 2026-12-04) → [140](issues/140-landing-narrow-collaborators.md) | built |
| 6 | `Runner.run` returns the run's outcome; the CLI prints it | Speculative | (grilled 2026-12-04) → [139](issues/139-run-returns-its-outcome.md) | built |

## User Stories

1. As phol, I want every free slot to work an issue as soon as quota allows, so that a run with one provider still runs issues in parallel.
2. As phol, I want to know whether Codex sandboxes running together break each other's login, so that I can decide whether [spec 6 Provider logins](../6-provider-logins/spec.md) has to come back.
3. As phol, I want everything about one provider in one place, so that changing how Codex or Claude Code is read, signed in or stopped touches one module, and a third provider would too.
4. As phol, I want Runner and Landing to ask the Forge and the Tracker what to do instead of reading config, so that their tests use a fake forge without branching on `forge` and `issues`.
5. As phol, I want `toddler plan` to run the same decision as `toddler run`, so that the plan never explains a schedule the run won't make.
6. As phol, I want Landing to depend only on what it uses, so that I can test it on real git without building a whole Runner.
7. As phol, I want run-level tests to check the run's outcome as data, so that rewording a message doesn't break them.

## Implementation Decisions

### 1. Stage (settled, built)

- **Settled (phol, 2026-12-04):** the `provider-role` queue in `Runner.stage()` is removed outright and not replaced by a per-provider lock ([125](issues/125-remove-provider-role-queue.md)). It came in with the first import (`b74761e`), with no spec, ADR or comment. Slots and reservations, added later, cover what it did. It never protected the Codex login anyway: Codex implementation and review stages already overlap.
- **Settled:** the Codex login risk is handled separately and checked by hand ([126](issues/126-check-concurrent-codex-logins.md)). Every sandbox gets a copy of the host's Codex login, including its refresh token. The first copy to refresh rotates the token, and the other copies then fail with `refresh_token_reused` ([codex-login-facts](../../../docs/research/codex-login-facts.md)). Spec 6 stays paused unless that check fails.
- **Settled (phol, 2026-12-04, grill session):** the split between Runner and a Stage module ([127](issues/127-stage-module.md)), after 125 lands:
  - **Stage owns** what happens inside the sandbox: create it, install, skill links and login copying, build and run the agent, scan for limit lines, the branch and merge fix round preparation, the checks afterwards (dirty tree, reviewer moved commits, merge fix ancestry, octopus merges), formatting and committing, verify, and teardown. It takes an abort signal, never a reservation, and never imports the Scheduler.
  - **Runner keeps** the scheduling half as one short private method: run the stage under its reservation (`scheduler.run`), and on failure either stop the provider for its limit or refresh quota, then rethrow. Both callers pass a reservation; the path where a stage takes its own reservation is removed (only tests used it).
  - **Dependencies** come in through Stage's constructor: sandcastle, the sandbox provider, config, root, git, authentication, clock. `main.ts` builds Stage and hands it to Runner, so Runner's optional `sandcastle`/`sandboxProvider` fields and their non-null assertions go.
  - **Git failures** keep their meaning: Stage gets Runner's `git`, so a host git failure is still a `HostError` that ends the run. `HostError` and `StageFailure` move to the Stage module; Runner's `attend` checks are unchanged.
  - **Verify with no agent:** Stage also verifies a given SHA in a fresh sandbox (create, install, verify, sweep, close, delete the temporary branch) and returns pass or fail with the output's tail. `Landing.verify` uses it; Landing still decides that a failure is a merge fix round.
  - **Provider differences** (Codex vs Claude Code auth, setup, agent, limit lines) move into Stage as they are. A later Provider seam takes them out of one caller.
  - **The stage log** path is returned on the stage result and on `StageFailure`; Runner's `stageLogs` map goes.

### 2. Provider seam (settled 2026-12-04, grill session)

- **The adapter owns everything that differs by provider:** reading usage (the wire format and the call, Codex RPC or Claude's `/usage` endpoint), reading the local login (replaces `codexAuth` and `claudeToken`), matching a usage label to a model, reading the limit line and which model it stops, building the agent for a stage (setup command and its stdin, the sandcastle agent, the variables to clear, the TMPDIR fix), the signal that stops the agent, the skill load line, its own doctor checks (the way `Forge.doctorChecks` works) and the `setup` sign-in commands.
- **Quotas' engine keeps** the stop map, stop conditions, thresholds and the throttle. The `<PROVIDER>_USAGE_COMMAND` override and `validateUsage` stay in the engine and wrap whichever adapter reads.
- **Provider names stay as keys.** `stopAt`, `roles.*.models`, `roles.*.efforts` and a project's stop-condition input keep `"codex"` and `"claude"`, so the `Provider` union stays. Beside it sits a registry, `Record<Provider, ProviderAdapter>`, the one place a name maps to its adapter.
- **`allowedCondition`** stops any provider whose reading says `allowed: false`. Claude always reports `null`, so behaviour is unchanged.
- **Logins:** the adapter only reads the local login. Toddler's own provider login ([spec 6](../6-provider-logins/spec.md)) stays paused, and would land behind the adapter's login method.
- **`efforts`** stays in config as static data: it checks config and types `Efforts`, and moving it would make config loading depend on the adapters.
- **How callers get it:** each adapter is built by a factory that takes its local-login reader, real by default (`claudeToken` reads the macOS keychain first, so tests can't fake it with an environment variable). Stage's constructor takes the registry in place of `authentication`, keeps `sandcastle`, and asks `adapter.agent({ sandcastle, model, effort })` for the setup command, its stdin and the wrapped agent. Everything else (Scheduler, plan, Quotas' default read, the CLI) imports the static registry, as it imports `providers` today; Quotas keeps its injected `read` for tests, and its default read is the override, else the adapter's read, throttled as now.
- **Where it lives:** one module per adapter plus one for the interface and registry, in a providers folder. The limits module and the skill load line are absorbed into the adapters, and `LimitSignal` moves to the interface. `codexRpc` moves into the Codex adapter. The quota module keeps only the engine, `Reading`/`Window` and `validateUsage`. The agents module keeps the shared sandbox mechanics: `stopAgent` takes the signal from the adapter, and `privateHomeAgent` takes the variables to clear and the environment prefix from the adapter.
- **Done means** no `provider === "codex"` or `"claude"` comparison outside the providers folder.

### 3. Forge and Tracker seams (settled 2026-12-04, grill session)

- **The Forge says whether it opens requests** with one optional field, `request?: { name: "pull request" | "merge request" }`, which NoneForge leaves undefined. `Runner.finished`, the end-of-run "Waiting on you" line, `Landing.recheck` and the deliveredSha persist test `forge.request` in place of `forge === "none"`. `Landing.request()` takes the name from it in place of `forge === "gitlab"`. `autoMerge` stays in config.
- **"Does this branch have a request?"** becomes `hasRequest(branch): Promise<boolean>`: true for an open, merged or closed request, false on NoneForge. `candidates()` calls it in place of `poll({ sha: "", base: "" })` and its `forge !== "none"` guard, so an issue whose request was closed by hand is still skipped. `findRequest` stays private with its own rule (ignore closed, so `deliver` opens a fresh one). `poll` is only about a delivered SHA.
- **NoneForge stays a Forge**: it finds the base, fast-forwards and checks ancestry. It just has no `request`.
- **The CLI asks the Forge too:** the Forge owns `signIn()` (`gh`/`glab`, a no-op on NoneForge) and its push-remote check (wrapping `validatePushRemote` with its own wording, a no-op on NoneForge). `offline()` and `main.ts`'s forge branches go.
- **The Tracker module** holds `Tracker`, `Spec`, `FilesTracker`, `localIssue` and `closeIssueFile`. The GitHub and GitLab trackers stay inside their forge, which builds them, because they share its `gh`/API client. `connect()` is still the one place that picks forge and tracker from config.
- **The Tracker owns closing:** `close(number, reviewedSha): Promise<string | undefined>` returns the SHA to deliver. FilesTracker gets `git` through its constructor and builds the close commit in a temporary worktree, and a bad path is still an `AttentionError("refused")`. The GitHub and GitLab trackers return `undefined`, because the request's `Closes #n` line closes the issue on merge. Landing's `close()` goes.
- **The Tracker names the branch:** `branch(number)` gives `toddler/local-N` or `toddler/issue-N`, unchanged, so resumed jobs are unaffected. `Runner.local()` goes.
- **The planning kit keeps reading config**: its template text is static and written at `toddler setup`.
- **Done means** no `config.forge` or `config.issues` comparison outside `config.ts`, `kit.ts`, `connect()` and the forge and tracker modules.

### 4. Fill pass (settled 2026-12-04, grill session)

- **One fill pass, `fillPass(scheduler, issues, jobs, running)`, in its own module** (`src/fill.ts`). It holds the order (merge fixes, then waiting jobs, then fresh issues), readiness, the hand-off to landing, admit then pick, and the stage label with its round. Scheduler stays about providers, slots and reservations. `planPass` goes.
- **It returns** `{ starts: { issue, role, stage, reservation }[], landing: Issue[], waiting: { issue, stage, why }[], heldByQuota }`. It reserves as it goes, because the ranker counts running sessions and two picks in one pass must see each other. `Runner.fill` starts `work` for each start and lands each landing issue. Plan prints the pass and releases every reservation in a `finally`.
- **It never awaits.** `forge.base` and `scheduler.refresh` stay in `Runner.fill` before the call, and plan keeps its own `quotas.refresh()`. `running` is the issues already in slots (the run's `working`, empty for plan).
- **`why` is a tagged reason**: `no-slot`, `not-parallel-safe` with its blockers, or `quota`. Plan words it exactly as today. Plan's quota wording, which lists every configured provider as stopped even one with no reading yet, stays as it is: spec 11 changes no behaviour.
- **One sleep rule**: `scheduler.sleep({ busy, heldByQuota })` returns `wakePlan()` or nothing. The run loop passes its slots plus landing jobs; plan passes its starts plus landing issues.
- **Quotas keeps its maps private** (`values`, `disabled`, `disabledModels`, `unverified`, `permanent`). Callers ask `quotas.reading(provider)` for the last reading and `quotas.stops(provider)` for `{ model?, reason, kind: "stop" | "unverified" | "permanent" }[]`. `wakePlan`, `ranked`, `planText` and `planJson` use them. No separate provider-availability module.
- **Order:** the Quotas change ([137](issues/137-quotas-reading-and-stops.md)) waits for the Provider adapters ([133](issues/133-provider-adapters.md)), which cut `quota.ts` down; the fill pass ([138](issues/138-one-fill-pass.md)) waits for 137, since both touch `plan.ts` and `scheduler.ts`.

### 5. Landing (settled 2026-12-04, grill session)

Grilled against the settled 135 and 136: by then `close()`, `local()` and Landing's `config.forge` checks are gone, so what Landing still takes from Runner is the job state, `persist`, `attend`, `landedThisRun`, `git`/`gitCommand`, the Forge, the Tracker, config, the clock, `stopping`/`interrupted` and `stages.verify`.

- **A job store in `src/jobs.ts`.** `Job`, `State`, `loadState`/`saveState` and `AttentionError` move there from `runner.ts` and `landing.ts`, beside a small `JobStore { jobs, persist(job, changes), landedThisRun }` that Runner and Landing share. Runner's `state`, `save`, `persist` and `landedThisRun` become the store's. `AttentionError` moves because Runner (review cap) and, after 136, the FilesTracker throw it too. `MergeFixNeeded` and `LandingEvent` stay in Landing.
- **Status changes stay with their owners.** `work` sets the stage statuses, Landing the landing ones, `attend` the attention. The store only persists; it holds no transition rules.
- **`attend` stays in Runner.** Runner wraps the call, `this.attend(issue, job, () => landing.land(issue, job, signal))`, and Landing only throws. Landing keeps its `jobs` set, which Runner reads.
- **Interruption comes in as a signal**, one per `land` call, as with Stage: `signal.aborted` in place of `runner.interrupted`, and the signal to `clock.wait`. Runner swaps its `AbortController` on reset, so a signal per call stays right where a held controller would go stale. `recheck()` takes none.
- **Git comes in twice, unchanged:** Runner's `git` (a failure is a `HostError`; `merge-base` exit 1 passes through) and the raw `gitCommand` for the host merge, whose exit 1 is a conflict and whose other failures pause the issue instead of ending the run.
- **Runner builds Landing** in its constructor: `new Landing({ jobs, git, gitCommand, forge, tracker, stages, config, clock })`. `main.ts` is unchanged. Landing no longer imports `runner.ts`.
- **Progress lines stay in Landing** (landed, the request URL, base moved, the merge fix round), as with 6.
- **Order:** [140](issues/140-landing-narrow-collaborators.md) waits for [136](issues/136-tracker-module.md) (close and branch names gone from Landing) and [139](issues/139-run-returns-its-outcome.md) (rewrites `run()` and reads `landedThisRun`, which moves into the store).

### 6. Run outcome (settled 2026-12-04, grill session)

- **Kept**, though the review marked it speculative: about 20 run tests stop matching strings, and every exit code ends up in `main.ts`.
- **`run()` resolves to a `RunOutcome`**: `{ stop, sleptMs, landed, waiting, needsAttention }`. `stop` is a tag (`no-issues`, `no-quota`, `interrupted`, `interrupted-sleeping`) or `{ error }`. `landed` is the issue numbers in landing order. `waiting` and `needsAttention` are jobs. Runner still chooses the waiting jobs, because it asks the Forge (`forge.request` after [135](issues/135-callers-ask-the-forge.md)).
- **A host error no longer rejects.** Once in-flight stages end, `run()` returns with `stop: { error }`. `main.ts` prints the summary, then the error on stderr, and sets exit code 1, so the output is the same as today.
- **The wording lives in `src/outcome.ts`**: the type plus a pure `summary(outcome): { lines, exitCode?: 1 }`, giving today's exact sentences and 1 when anything needs attention. `main.ts` prints the lines and applies the exit code.
- **Known quirk, kept:** an interrupted run with an attention job exits 1, not 130 (attention overwrites the 130 set by Ctrl+C). Spec 11 changes no behaviour.
- **Progress lines stay in Runner**: `[run] … sleeping until`, `[run] woke` and `[issue #n] paused:` are printed while the run is going.
- **Order:** [139](issues/139-run-returns-its-outcome.md) waits for 135 and [138](issues/138-one-fill-pass.md), which both rewrite parts of `run()`.

ADR conflicts: none found. [ADR 0001](../../../docs/adr/0001-code-agent-or-cut.md) is the only ADR.

## Testing Decisions

### 1. Stage

- The test that pins the queue ("same provider/role sessions queue while distinct roles can proceed") is replaced by one showing that same-provider, same-role stages run at the same time.
- The stage rules (merge fix preparation and checks, reviewer can't move commits, formatting, verify, model and effort passed to the agent, provider limit seen in the stream) are tested on Stage directly in their own test file: real git, a fake sandcastle. They move out of the workflow tests that build a whole Runner to reach them.
- Workflow tests that replace `runner.stage` on the instance pass a fake Stage to Runner instead; what they assert stays the same.
- Landing's verify tests go through Stage's verify with the same fake sandcastle.

### 2. Provider seam

- Each adapter gets its own test file: the usage-parsing tests now in the workflow tests, the limit-line tests split by provider, the skill load line, model matching, and the agent it builds on a fake sandcastle with a fake login (Codex: `auth.json` through the setup command's stdin and `CLAUDE_CODE_OAUTH_TOKEN` cleared; Claude: the token and `CLAUDE_CODE_TMPDIR` in the environment; both: the stop signal).
- The Codex-specific asserts in Stage's "uses the requested model" test move to the adapter tests. Stage's tests use a fake adapter and check that Stage passes model and effort to it and that a line the adapter's limit reader recognises comes back on the `StageFailure`.
- The quota validation test and the agent-stop tests stay (the latter pass the signal). New: `allowed: false` stops whichever provider gave the reading.

### 3. Forge and Tracker seams

- The files tracker tests in `forge.test.ts` (reading a spec, open issues and `blocked_by`, frontmatter parsing) move to `tracker.test.ts`.
- The close-commit tests in `workflow.test.ts` (already closed, frontmatter rewrites, a bad path refused) become `FilesTracker.close` tests on real git, with no Runner. Landing's workflow tests keep only that the SHA `close` returns is what gets merged and delivered.
- New: `hasRequest` counts a closed request (GitHub and GitLab). NoneForge has no `request` and `hasRequest` is false. `request.name` is "pull request" on GitHub and "merge request" on GitLab.
- The workflow fixture decides once, when it builds its fakes: the fake forge gets `request` (undefined for "none") and `hasRequest` from its delivered set, and the fake tracker gets `branch` and `close`. Runner and Landing never see `config.forge` or `config.issues`.

### 4. Fill pass

- New `tests/fill.test.ts` calls `fillPass` on a real Scheduler with an injected `read` and asserts on the returned data: the order (taking over the workflow test "merge fixes take a free slot ahead of fresh issues", which goes), issues not ready skipped, approved and landing jobs in `landing`, each tagged `why` with `heldByQuota`, the stage label with review and merge fix rounds, and running issues counting against slots.
- `plan.test.ts` keeps only wording: the text, `--json`, and that every reservation is released, built on `fillPass`. Its `quotas.unverified.add` becomes a failed read through the injected `read`.
- The run loop's sleep tests in `workflow.test.ts` stay. `scheduler.test.ts` gains one: `sleep` returns nothing while `busy > 0` or not `heldByQuota`.
- Asserts on `quotas.disabled`/`disabledModels` in `scheduler.test.ts` and `workflow.test.ts` move to `quotas.stops(...)`.

### 5. Landing

- **Rule:** a test that asserts only on what Landing does to the job and the forge moves to a new `tests/landing.test.ts`, which builds Landing directly on real git with a fake forge, a fake tracker, a fake Stage verify and an in-memory `JobStore`. A test that asserts on what Runner does next (dependents, slots, stages, reviews) stays in `workflow.test.ts`.
- **Move:** chain proof (a foreign commit or hand-edited merge refused); close commit then a chain of host merges; both NoneForge compare-and-swap tests; the three GitHub head tests; behind → host merge → verify → merged SHA delivered; ci-failed is a merge fix from the pushed head; each forge attention reason stops landing; landingPollSeconds and an interrupt ending the wait; a refused delivery; a long verify failure's tail; the landing half of the merge fix cap; the files tracker merge fix from the pushed close commit; a resumed job re-polls first; `recheck` landing a hand merge.
- **Stay:** dependents blocked or unblocked by landing, implementation → review → PR, merge fix → delta review → landing again, rejoining landing at the back, a local run without autoMerge, an on-hold approved job, after a host fault.

### 6. Run outcome

- New `tests/outcome.test.ts` pins every summary line once: each stop tag, the error message, `Slept` only when `sleptMs > 0` and rounded to minutes, `none` for empty lists, `#n branch` vs `#n <request url>`, the attention detail with its log, and when `exitCode` is 1.
- `workflow.test.ts` loses its `summary()` helper and the `process.exitCode` save and restore. Run tests assert on the returned outcome. The tests that count `[run] woke` and `still stopped` lines keep a plain console capture, for that only.
- New: a host error resolves to `stop: { error }` after in-flight stages end.

## Out of Scope

- Per-sandbox Codex logins ([spec 6](../6-provider-logins/spec.md), paused).
- Slot count and quota reservation rules ([spec 9](../9-scheduling-and-quota/spec.md)). Candidate 4 changes where those rules are decided, not the rules themselves.
- Behaviour changes. Every candidate is a refactor: a run does the same thing before and after.

## Further Notes

This spec was called *Stage design* until 2026-12-04, when it became the home for the whole architecture review. Vocabulary: [GLOSSARY.md](../../../GLOSSARY.md) (**Stage**, **Slot**, **Agent**, **Role**, **Provider**, **Job**). In the code today the queue's map is called `slots`, which clashes with the glossary's **Slot**. Removing the queue removes the clash.
