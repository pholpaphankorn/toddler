# Multiple projects

## Problem Statement

toddler runs one project at a time per run, and a person often runs it in several terminal windows, one per project. Each run keeps its own quota reader, its own forge request pool and its own agent slots. Nothing is shared between them, so the limits that matter most are multiplied instead of kept:

- Every run reads the Claude and Codex usage endpoints once per two minutes per provider. The Claude endpoint has already answered HTTP 429 when read that often. Three runs read it three times as often.
- Every run spends the person's GitHub budget. The REST and GraphQL budgets are 5,000 requests an hour each, per user, and the person's own `gh` and IDE use draws from the same budgets. One busy project already uses about 1,900 GraphQL points an hour in the worst case. Three such projects would use about 5,700, more than the whole hour.
- A rate-limit reply sleeps only the run that got it. The other runs keep calling the forge.
- Each run may hold ten agent sessions. Three runs can hold thirty on a laptop with eight cores and 16 GB of memory.
- Each stage takes about 62 MB of worktree and a 16 MB npm cache, and nothing checks free disk space. Leftovers from crashed or dirty stages are never removed. Over a night nothing says how much disk or memory the runs used.

Starting each project by hand is also the wrong shape. A person with a parent folder holding several projects wants one command to start toddler on all of them, each working independently.

## Solution

Two things change.

First, a run in a parent folder starts one independent run for each project under it that has been set up with `toddler init`. Each project run has its own lock, state, slots, loops, logs and landing. One project's run ending or failing does not stop the others. The parent run waits for all of them and shows each project's outcome.

Second, the limits that protect the machine and the person's accounts are kept once for the whole machine, in one per-user folder that every run reads and writes under a lock. The shared limits are:

- one quota reading per provider, with one shared back-off after an HTTP 429 or 403;
- one forge request budget per GitHub account, with a REST bucket and a GraphQL bucket that match GitHub's two budgets;
- one cap on agent sessions running at once across all runs;
- a memory gate and a disk gate before each new session or stage starts;
- a cleanup of leftovers older than a week, which never touches what a live run holds;
- one summary per night of what the runs used and what they waited for.

The shared limits live in one machine-level settings file. A project's own settings stay in its `.sandcastle/config.json`.

## User Stories

1. As a person with several projects in one parent folder, I want to run `toddler` in that folder and have each project start its own run, so that I do not open one terminal per project.
2. As a person with several projects, I want each project's run to work independently, so that one project's failure or long landing does not hold up the others.
3. As a person who runs `toddler` in several windows, I want the runs to share one quota reading per provider, so that the Claude and Codex usage endpoints are read no more than one run would read them.
4. As a person who hits a rate limit on the Claude usage endpoint, I want every run to stop reading it for the same back-off, so that one 429 does not get repeated by each run.
5. As a person on one GitHub account, I want all runs to share one request budget per budget type, so that several projects cannot use up the hour I need for my own `gh` work.
6. As a person whose budget is nearly spent, I want the runs to wait instead of calling the forge, so that the budget refills before the next call.
7. As a person with a laptop of limited memory, I want one cap on the agent sessions running across all projects, so that three projects do not start thirty sessions together.
8. As a person whose Mac is short of memory, I want no new session to start while the system reports memory pressure, so that a night does not drive the machine into swap.
9. As a person whose disk is nearly full, I want new stages to wait instead of starting, so that a full disk does not end every run halfway through a stage.
10. As a person who wants disk back after a few days, I want leftover worktrees, crash-left sandbox roots and host temp directories older than a week removed, except what a live run still holds.
11. As a person who wakes up after a night, I want one summary of reads, forge calls, sessions started, waits and disk cleanup for each project and for the machine, so that I can see what the night used.
12. As a person who runs `toddler run --loop <name>` from a parent folder, I want that loop selection passed to each project's run, so that the parent run follows the same rule as a single project.
13. As a person who stops a parent run, I want every project's run to stop cleanly, so that no run is left holding a session or a lock.

## Implementation Decisions

- **Parent run.** `toddler` run in a folder that is not itself an initialised project starts one run per direct child folder that is an initialised project. A folder that is itself an initialised project runs only itself, as today. Discovery looks one level down; it does not recurse. Each project's run is a separate process with its own log, so a crash in one does not end the others. The parent waits for all of them, then prints one line per project with its outcome. A `--loop` selection from the parent applies to every project run. The project set is one of the open choices below.
- **Independence.** Each project run keeps its own lock, state file, slot count (`maxParallelIssues`), loops and landing. Two runs in the same project are still refused by that project's own lock, as today. The machine-wide limits below are added on top of each run's own limits; they never raise a run's own limit.
- **Machine settings.** One per-user settings file holds the shared limits and the machine-wide folder that holds the shared state. A project's `config.json` keeps its project-only settings. A value set in a project's config for a shared limit is refused with a message naming the machine settings file, so one limit has one place.
- **Shared state.** The shared state is one per-user folder outside every project. Each file is written whole, by a temporary file renamed into place. Every reader and writer holds a machine-wide lock, which records the holder's process ID and start time, so a lock left by a dead process is cleared, as spec 12 already does for a project's lock. A lock held by a live process of the same start time is respected.
- **Quota reading.** The one quota reader per provider replaces the per-run throttle. A reading is shared for the `quotaReadGapMs` interval, so at most one network read per provider per interval across all runs. A rate limit or refusal from the usage endpoint (HTTP 429 or 403) sets one shared back-off for that provider: `Retry-After` when the server sends it, else five minutes, capped at one hour. Claude Code's own client uses the same back-off. While a back-off is set, no run starts a stage that needs that provider. Sessions already running carry on, as they do today.
- **Forge budget.** Every forge call from any run goes through one shared budget per GitHub account, with two buckets: a REST bucket and a GraphQL bucket, each a rolling hour. Each bucket's cap is a share of GitHub's own hourly limit, which is 5,000 for each. The default share is one of the open choices. Each call is charged its estimated cost, the same as the cost notes in the outside-server research. When a bucket is nearly spent, a run waits for the bucket to refill instead of calling. The live remaining count, read from GitHub's rate-limit endpoint at most once per quota interval, overrides the local count when it is lower. The forge's own rate-limit reply sets a shared cooldown as well as the run's own sleep, so the other runs also hold their calls. The forge's in-process fetch sharing and the per-run rate-limit sleep stay as they are; the shared budget sits in front of them.
- **Forge budget and the role loops.** The per-run budget that spec 19 builds (its issue 268) remains for one run. The shared budget wraps it. A run that is alone still gets one budget, and that budget is the machine's budget.
- **Session cap.** A session is one agent stage (implementation, review, finder or testing) or one verify run in a sandbox. The machine keeps one count of live sessions across all runs. A session starts only when a machine slot and the run's own slot are both free, and the machine slot is held for the session's whole life. The default cap is one of the open choices. Finder stages (spec 19) count like any other session.
- **Memory gate.** Before a session starts, the host reads the system's memory-pressure level. While the level is at warning or critical, no session starts; running sessions carry on. The pressure level is used, not the count of free bytes, because free bytes on macOS undercount memory that the system can reclaim. Issue 304 confirms how the level is read on the target Mac before any code depends on it.
- **Disk gate.** Before a stage creates its worktree, the host reads the free space on the volume holding the project. Below a floor, no new stage starts. The run waits, shows "disk low" in its summary, and starts again when space returns. The floor is one of the open choices. Stages already running finish. The gate runs after the cleanup below has had its chance.
- **Night cleanup.** Leftovers are removed when they are older than seven days and no live run holds them: preserved worktrees, sandbox roots left by a crash, host temp worktrees left by a crash, and dirty verify worktrees with their branches. A run never removes what a live run holds, and each removal is written to the night summary. A preserved worktree that still has uncommitted edits is never removed by the night cleanup. The summary lists it so a person can decide.
- **Night summary.** One summary per local calendar day, for the whole machine and for each project. It holds the quota reads, the forge calls charged to each bucket, the sessions started, each wait and its reason (quota back-off, forge budget, session cap, memory pressure, disk floor) and what the cleanup removed. The doctor command gains rows that show the day's summary and the current shared limits.
- **Shared limits under spec 19.** The shared budget covers every loop's calls, including the finder and testing loops, because they reach the forge through the host. Loop selection from spec 19 is unchanged for each project run.
- **Out of the parent run.** A parent run never edits a project's code, config or state. It only starts, waits and reports the project runs.

## Testing Decisions

Tests check external behaviour only: how many reads, forge calls and sessions happen, which waits are reported and what the summary and the directory listing hold. A test never checks the code that does the work.

- **Parent discovery.** Test with a fixture parent folder that holds three children: one initialised project, one plain folder and one initialised project whose lock is held. The parent starts the first two and reports the third as refused. The initialised project that is itself a folder with the parent's config runs alone.
- **One quota reading.** Test with a counting fake provider and two fake runs that read in the same interval. One network read happens. A 429 from the fake provider sets one back-off; both runs wait for it, and the second run's stage start is held until it ends.
- **Forge budget.** Test with a counting fake forge that two fake runs together never exceed one bucket's cap in the hour. A rate-limit reply from one run's call holds the other run's calls. The live remaining count, when lower than the local count, holds the calls.
- **Session cap.** Test with two fake runs that each want ten sessions and a machine cap of ten: at most ten sessions run at once, and each released session lets the next start.
- **Memory gate.** Test with a fake memory-pressure reader: at warning or critical no session starts, and when the level falls back the held session starts.
- **Disk gate.** Test with a fake free-space reader: below the floor no stage creates a worktree, the summary says disk low, and the stage starts when space returns.
- **Night cleanup.** Test with a fixture folder of leftovers: one clean and dated eight days ago, one clean and dated six days ago, one eight days old but held by a live run, and one eight days old with uncommitted edits. Only the first is removed, the removal is written to the summary, and the edited one is listed there and kept.
- **Night summary.** Test with the fake runs above that the summary holds each read, call, session and wait with its reason, for the machine and for each project.
- **Stop.** Test that stopping the parent stops every project's run, and that no machine slot remains held afterwards.
- **Shared-lock recovery.** Test that a shared lock held by a dead process is cleared, and one held by a live process with the same start time is respected.
- Prior art: `tests/scheduler.test.ts` for slots and admission, `tests/forge-cooldown.test.ts` for the rate-limit cooldown, `tests/forge.test.ts` for the forge fixtures, `tests/runner-fixture.ts` for the fake agent and fake forge, and `tests/dead-run.test.ts` for the lock recovery.
- Once, by hand on a Mac, run two project runs from one parent folder against scratch repositories with the fake agent, and record the summary and the shared folder listing in the evidence folder.

## Out of Scope

- Rewriting the planning role to act across projects. The planning role (spec 5) stays per project.
- The security role's private findings place, which the security role's spec decides, including whether it is shared across projects.
- Blocking the sandbox's open network, and any per-site rules. The sandbox controls and parent controls specs (17) decide those.
- A package cache shared between sandboxes. Each sandbox keeps a private home by design, so a shared cache needs a sandbox write path that the sandbox controls work must decide.
- Provider sign-ins. Spec 6 stays paused; runs keep using the person's own CLI sign-ins.
- Forge limits other than GitHub's. GitLab's and Bitbucket's limits are not in the research, so the shared budget is built for GitHub's two buckets, and other forges follow once their limits are researched.
- Changing a single run's own limits, such as `maxParallelIssues` and the default `quotaReadGapMs`.

## Further Notes

- Builds on spec 19 (role loops). The loop-selection issue (266), the finder stage (267) and the per-run forge budget (268) are blockers where listed in the issues below. The first issue of this spec, 300, has no blocker, so its work can start in parallel with spec 19.
- Research behind the numbers: `docs/research/outside-server-limits.md` and `docs/research/local-resources.md`, both on the unmerged branches `research/outside-server-limits` and `research/local-resources`. The research covers one project. Its worst-case figures are about 1,900 GraphQL points and about 1,100 REST requests an hour for one busy project, 30 quota reads an hour per provider per run, about 0.3 to 0.4 GB of memory per agent CLI, and about 0.9 GB of disk at peak for one project. The three-project figure above is those numbers multiplied out, not a measurement.
- Open choices, each with a recommended answer. The issues below assume the recommended answer. If the captain picks another, the issues change with it.
  1. Which projects the parent run starts: every direct child folder that is an initialised project (recommended), or only the projects listed in the machine settings file.
  2. The forge budget's share of GitHub's hourly limit: 80 percent, 4,000 for each bucket (recommended), or 50 percent, 2,500 for each bucket, which leaves more room for the person's own `gh` and IDE use.
  3. The machine-wide session cap: 10 (recommended), the same as one project's `maxParallelIssues`, or 6, which keeps a laptop quieter and makes a night slower.
  4. The disk floor: 10 GB of free space on the project's volume (recommended), or 20 GB, which stops earlier.
- The machine settings file and the machine-wide folder are not open choices. Every limit here is shared across runs, so one place must hold them.
