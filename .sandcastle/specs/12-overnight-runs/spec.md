---
title: Overnight runs
labels: [wayfinder:map, adult]
status: open
---
<!-- Wayfinder map. Tickets are files in issues/ with `parent: 12`. All carry `adult` so `toddler` never tries to implement them. -->

## Destination

A spec, ready for toddler to build, that makes a run safe to leave overnight: (1) concrete tests, both scenario tests at the Runner level and a fake-agent smoke run of the real CLI, that inject the failures a night can bring and check the run keeps going; and (2) toddler-ready issues that fix every risk those tests or a code read expose, each with its tests.

## Notes

- **The bar** (phol, 2026-12-07): a run ends only when the backlog is done or something truly needs phol. A failure an agent or toddler can get past (an implementer that forgot to commit, a flaky install, a transient forge, network or provider error) is handled inside the run and does not park the issue. A crash of the toddler process from an error it throws itself is a bug to remove. **Needs attention** is only for what a person must fix (glossary updated).
- **What phol saw**: most likely the process dying (not a hang). No run log exists, so the cause is unknown; the [failure audit](issues/141-failure-audit.md)'s top suspect is a network blip in the fill pass (`git fetch`, `gh pr list`) that throws outside `attend` and ends the run as a host error.
- **Settled while charting** (phol, 2026-12-07):
  - Tests are both kinds: **(A)** Runner-level scenario tests in `npm test` (fake sandcastle, forge and clock, like `workflow.test.ts`), and **(C)** one fake-agent smoke run: the real `toddler run` with real git and sandboxes, a scripted agent CLI that misbehaves on purpose and a flaky local origin (the fake `gh` was dropped; details in [How the overnight tests are built](issues/146-overnight-tests.md)). No overnight soak on real providers.
  - Every run writes its own log under `.sandcastle/logs/`, and keeps the Mac awake for as long as it runs with `caffeinate -is` (`-s` holds only on AC power; a closed lid with no external display still sleeps). No watchdog that restarts a dead run: it would hide the bugs this spec fixes.
  - **The internet going down** never ends the run or parks an issue: the run goes idle, checks about every 5 minutes, and carries on when it's back (details in [Transient forge, tracker and network failures in the run loop](issues/144-transient-outside-failures.md)).
  - **Polling outside servers** (quota endpoints, `gh`, `glab`, `git fetch`) keeps a margin: half the rate each server allows, e.g. a quota read every 120 s where the limit is one per 60 s (details in [How often toddler polls outside servers](issues/150-polling-margins.md)).
  - **Disk space** never runs out over a night: whatever toddler creates for an issue is cleaned up once it is done with that issue (what is cleaned and when: [What toddler cleans up after an issue, and when](issues/152-cleanup-after-issues.md)).
  - Logins: a provider whose login expires mid-run renews it if toddler can, else is stopped and the run carries on with the other provider. Toddler holding its own provider logins ([spec 6](../6-provider-logins/spec.md), paused) stays out unless renewal cannot be done without it.
- Code today: [runner.ts](../../../src/runner.ts) (`attend`, `candidates` skips an issue needing attention since this run started, `run`'s catch ends the run on any error out of `fill`; `landing.recheck` catches per job), [stage.ts](../../../src/stage.ts) (the after-stage checks: uncommitted files, branch moved, no commits, formatter, verify; `HostError` for host git), [landing.ts](../../../src/landing.ts), sandcastle's `idleTimeoutSeconds` (default 600, toddler leaves it).
- Tracker: these files, same conventions as spec 9. Claim = `assignee:` frontmatter; resolve = `## Answer` + `status: closed`; blocking = `blocked_by`. Ticket numbers continue from spec 11 (141+). Fix issues come after the map, from `.sandcastle/templates/issue.md`.
- Vocabulary: [GLOSSARY.md](../../../GLOSSARY.md) (**Run**, **Stage**, **Needs attention**, **Job**, **Local login**, **Provider limit**).
- Skills: grilling + domain-modeling (HITL), research (research tickets), tdd and codebase-design for the test ticket.

## Decisions so far

- [Every way a run ends early, parks an issue, or hangs today](issues/141-failure-audit.md): top risks are a network blip in the fill pass (`git fetch`, `gh pr list`) ending the run, Claude's ~8 h access token never renewed, the Mac sleeping, transient failures parking issues for the night, agent-fixable failures with no retry, waits with no limit, and a stale `runner.lock` after a crash.
- [What happens when a local login expires mid-run, and whether toddler can renew it](issues/142-login-renewal-facts.md): both CLIs exit 1 on a dead login, with stream lines toddler doesn't match yet; Codex sandboxes can break the host login (shared refresh token, `refresh_token_reused`), Claude's can't; toddler can renew access tokens on the host before each stage, not the login itself; untested: give Codex sandboxes no refresh token.
- [Which stage failures go back to the agent in the same run](issues/143-agent-fixable-failures.md): every after-stage failure goes back to the agent (with a note) or is retried as it was, never committed by toddler; the issue needs attention only after 6 stage failures in a row (`maxFailedStages`, separate from review rounds).
- [The rate limits of every outside server toddler polls, and how close a night comes to them](issues/149-outside-server-limits.md): GitHub GraphQL is the tightest known budget (~2.6× headroom on a busy night, mostly landing polls and per-issue `hasRequest`, which alone exhausts it at a ~100-issue backlog); quota endpoints have undocumented limits; `gh` hides `Retry-After`; a `gh` limit error in fill ends the run.
- [Transient forge, tracker and network failures in the run loop](issues/144-transient-outside-failures.md): after a failed outside call, a no-auth HTTPS check of the forge tells offline from real; offline the run starts nothing and checks every 5 min with no limit; rate limits sleep to reset, unknown errors back off and end the run after 1 h, auth ends it at once; `refused` only for real forge rejections; only non-network main-repo git ends the run; one shared base fetch.
- [What a night uses up on the Mac: disk space, git locks, memory and CPU](issues/151-local-resources.md): a normal stage leaves nothing, but kept and crash-left worktrees (60 MB `node_modules` each), local branches and `state.json` verify output are never freed and there's no free-space check; git lock risk is low (only the base ref's fetch can collide); 10 parallel runs slow, not broken, apart from two sleep-based tests that may flake.
- [A local login that expires or fails to renew mid-run](issues/145-login-expiry-mid-run.md): a `loginSignal` per adapter; renew on the host before a stage when under 2 h is left; a stage that fails on login gets one renewal and one retry and costs nothing, else the provider is stopped until a fresh login check passes (startup too, replacing the permanent lock); Codex sandboxes get no refresh token; two by-hand checks come first; no spec 6.
- [How the overnight tests are built: Runner scenario tests and a fake-agent smoke run](issues/146-overnight-tests.md): scenario tests go in a new `tests/overnight.test.ts` on a shared Runner fixture, with failures injected through the real `Stage` over a misbehaving fake sandcastle, scripted outside calls and the fake clock; the smoke run is `npm run smoke:overnight`, by hand on a Mac, with one fake agent CLI that replays recorded streams, both providers faked, a temp home so your real logins are never touched, and a flaky local origin instead of a fake `gh`; each fix issue brings its own tests, and the smoke run comes last.
- [Waits that never end: landing polls and commands with no time limit](issues/147-waits-that-never-end.md): a request `waiting` over 3 h online needs attention (`landing-stuck`), the clock restarting per delivery and per run; sandbox commands over 1 h are killed and handled as that check failing; a stage over 3 h is one stage failure; interrupt kills running commands; failing quota reads sleep with no limit, logged hourly.
- [A run that dies or is killed: the lock and other leftovers](issues/148-dead-run-leftovers.md): a lock whose PID is dead or reused is cleared at start; SIGHUP stops cleanly like Ctrl+C; uncaught errors log their stack and exit as a bug; the run log is written synchronously and ends with `run ended`, so the next run reports one that didn't; a resumed stage costs nothing and the host aborts git it left half-done.
- [How often toddler polls outside servers, and the margin it keeps under their limits](issues/150-polling-margins.md): every server is called at most at half its limit (one call per x s → every 2x s; a budget of x → everyone under x/2); `hasRequest` once per issue per run; landing polls every 120 s (floor 30); quota reads stay 120 s and fixed; a quota 429 waits for `Retry-After` (else 240 s) and logs its headers once.
- [What toddler cleans up after an issue, and when](issues/152-cleanup-after-issues.md): a landed issue's worktrees, local, tracking and remote branches are deleted (toddler deletes the remote itself); needs attention keeps files and branches but drops ignored files (`git clean -fdX`); a start-up sweep after the stale-lock check clears verify worktrees and landed or closed leftovers, never `$TMPDIR`; `state.json` drops verify output once used; under 5 GB free the run sweeps, then waits like offline; the two flaky sleep tests get a fix issue.

## Not yet specified

- Writing the spec itself: Problem, Solution, User Stories, Implementation and Testing Decisions from the settled tickets, then breaking it into toddler issues (the run log and `caffeinate` included).

## Out of scope

- A watchdog or supervisor that restarts a dead run (settled while charting).
- An overnight soak test on real providers (settled while charting).
- New features, speed, and the paused [spec 5 PM role](../5-pm-role/spec.md) and [spec 6 Provider logins](../6-provider-logins/spec.md), unless a login renewal needs spec 6.
