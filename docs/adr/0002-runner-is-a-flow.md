# The run loop is a flow of functions, not a class

`Runner` is a flow: start up, get ready, start work, decide what comes next, repeat, stop. Its steps already sat in their own files, but the state stayed on the class, so every step could read and change all of it.

1. **Steps are functions.** `createRun()` builds the pieces and connects them; `run()` is the loop.
2. **State has one home each**, and a step is handed only the parts it uses. No function receives the whole run.
3. **Only outage state is hidden**, behind `createOutage()`: several calls wait on it at once, so nothing else may change it. The rest is plain data.
4. **Deciding is kept apart from doing.** `decideNext` takes facts and returns one answer.
5. **Behaviour stays the same**, failures included.

This replaces the part of [spec 15](../../.sandcastle/specs/15-readable-layout/spec.md) that kept `Runner` as one class. Its rule that no helper receives the whole class stands.

## Who holds the state

Before: every helper reads and writes Runner's fields.

```mermaid
flowchart TB
  session["run-session.ts"] --> runner
  runner["Runner class<br/>loop + wiring + all run state"]
  runner <-->|"reads and writes fields"| outage["outage.ts"]
  runner <-->|"reads and writes fields"| disk["disk.ts"]
  runner <-->|"reads and writes fields"| sweep["sweep.ts"]
  runner <-->|"reads and writes fields"| review["implement-review.ts"]
  runner <-->|"reads fields, calls back"| issue["issue.ts, candidates.ts"]
  runner <-->|"live getters"| parts["StageCalls, Finders,<br/>Landing, PlanningGate"]
```

After: each piece holds its own state, and each step gets only what it uses.

```mermaid
flowchart TB
  session["run-session.ts"] --> create["createRun()<br/>builds and connects"]
  session --> run["run()<br/>the loop"]
  create --> state
  run --> steps["Steps<br/>startUp, getReady,<br/>startWork, waitOrStop, outcome"]
  run --> pure["Stateless decision<br/>decideNext"]
  steps -->|"only what each needs"| state
  steps --> parts["StageCalls, Finders,<br/>Landing, PlanningGate"]
  parts -->|"only what each needs"| state
  subgraph state["State, one home each"]
    outage["createOutage()<br/>hidden"]
    stop["stop"]
    slots["slots"]
    disk["disk"]
    cleanup["cleanup"]
    issues["issue loop"]
  end
```

## One pass of the loop

Before: `fill` does three jobs and touches all the state.

```mermaid
flowchart TB
  start["Start up"] --> ready["Get ready"]
  ready --> may{"May work start?"}
  may -->|Yes| fill["fill()<br/>wait until ready, choose, start"]
  may -->|No| busy
  fill --> busy{"Anything running?"}
  busy -->|Yes| wait["waitForWork()"] --> ready
  busy -->|No| late{"Did work end<br/>during the pass?"}
  late -->|Yes| ready
  late -->|No| idle{"idleDecision()"}
  idle -->|"Wait or sleep"| pause["Wait or sleep"] --> ready
  idle -->|Stop| stop["Return the outcome"]
```

After: four boxes. The order of the work is the same.

```mermaid
flowchart TB
  start["startUp"] --> ready["getReady<br/>online, merges checked, landed work cleaned"]
  ready --> work["startWork<br/>fill the free slots"]
  work --> next{"decideNext"}
  next -->|"Go again, or wait first"| ready
  next -->|Stop| stop["outcome"]
```

Inside `startWork`:

```mermaid
flowchart LR
  may{"mayStart?"} -->|Yes| until["waitUntilReady"]
  until -->|Ready| read["readQueue"] --> choose["choose"] --> begin["start"]
  begin --> idle{"Issues idle and<br/>nothing ended?"}
  idle -->|Yes| finder["Start a finder"] --> done["Done"]
  idle -->|No| done
  may -->|No| done
  until -->|"Cut short"| done
```

- `getReady` waits to be online, rechecks merges, cleans up landed work and plans the next batch.
- `startWork` answers whether the pass must start over (it was offline or rate limited).
- `decideNext` works on what `takeStock` found: whether to start over, whether something is running, whether work ended during the pass, and the idle facts. `takeStock` also raises a failure that background work ended with. The checks run in this order: start over, go again; something running, wait for it; work ended, go again; otherwise wait for a retry, sleep for quota, or stop.
- `waitOrStop` carries out that answer.

Nothing awaits between `takeStock` and carrying out the decision. Otherwise work that ended or failed in that moment would go unseen, and the run could stop early.

## When a step fails

The diagrams show the path where nothing fails. A failure that a step does not handle itself is caught at one of three levels:

1. **Failed read** of the base, the issue list or a finder's issues. Offline or rate limited: wait, then start a new pass. Login expired, or failing nonstop for an hour: level 3. Otherwise back off for 1, 2, 4 and up to 15 minutes while running work carries on.
2. **Disk failure.** Wait for space, then start a new pass. If interrupted while waiting, let running work finish and end as `interrupted`.
3. **Anything else.** Start nothing new, let running work finish and end as `host-error` with the usual report. A ranking error or an expired login also cancels the running stages.

| Step                                                                      | What happens                                                                                                                                              | Run goes on? |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `startUp`: leftovers, sweep, resume, first plan                           | Each logs its failure or carries on without the result. A failed backlog read is retried by a later sweep.                                                | Yes          |
| `getReady`: wait online                                                   | Probes every 5 min until back or interrupted                                                                                                              | Yes          |
| `getReady`: recheck merges                                                | Offline waits; rate limit sleeps; other errors back off for that issue; login or 1 h → level 3; disk → level 2                                            | Mostly       |
| `getReady`: clean landed issues                                           | Git failures are logged. Failing to save the job → level 2 or 3                                                                                           | Mostly       |
| `getReady`: plan the next batch                                           | Failed base read ignored; failed planning leaves the queue unplanned                                                                                      | Yes          |
| `waitUntilReady`                                                          | Low disk waits. Free space cannot be read → level 3                                                                                                       | Mostly       |
| `fill`, `readQueue`: read base, list issues                               | Level 1                                                                                                                                                   | Mostly       |
| `fill`, `readQueue`: `git rev-parse`, load the tracker's view of the base | Level 3 unless the disk is low                                                                                                                            | No           |
| `readQueue`: quota read                                                   | That provider sleeps                                                                                                                                      | Yes          |
| `readQueue`: checks for one issue                                         | Only that issue backs off; login or 1 h → level 3                                                                                                         | Mostly       |
| `choose`: ranking                                                         | Releases every reservation, then level 3                                                                                                                  | No           |
| `start`: an issue or landing, in the background                           | The issue needs attention. Offline, it is picked up again later. Disk waits and retries. A host error is recorded and surfaces in the next pass → level 3 | Mostly       |
| `fill`: start a finder                                                    | Its issue read → level 1. A failed session is logged; other errors are recorded like an issue's                                                           | Mostly       |
| `waitOrStop`: wait for running work                                       | Background work never rejects here; a failed quota poll puts the provider to sleep                                                                        | Yes          |
| `waitOrStop`: wait or sleep                                               | An interrupt ends it early; not a failure                                                                                                                 | –            |
| `finish`                                                                  | Failed base re-read is logged                                                                                                                             | –            |
| `outcome`                                                                 | Not caught: `run()` rejects, and `run-session.ts` logs "run ended" and rethrows                                                                           | No           |

With no forge, or in `toddler plan`, reads are not retried, so level 1 does not apply.

Two rules keep this true:

- `choose` hands over live quota reservations. Nothing may await or throw between its return and `start` tracking each issue, or a reservation leaks. That is why the reads sit in `readQueue`, before it. `choose` releases what it took when the ranker fails or the deadline is too close.
- Level 1 covers all of `fill`, because starting a finder reads issues too.

## What each step uses

`W` changes it, directly or by calling it; `R` only reads it. Run notes are the base and what the run keeps between passes.

Before: the marks show what each step touched, but the class let every step reach all of it.

| Step                        | stop | outage | disk | cleanup | slots | issue loop | jobs | run notes |
| --------------------------- | ---- | ------ | ---- | ------- | ----- | ---------- | ---- | --------- |
| Start up                    | –    | W      | –    | W       | R     | W          | W    | W         |
| Get ready                   | R    | W      | –    | –       | R     | –          | W    | W         |
| `fill`                      | R    | W      | W    | W       | W     | W          | W    | W         |
| `waitForWork`               | R    | R      | –    | –       | R     | –          | –    | W         |
| `idleFacts`                 | R    | R      | –    | –       | R     | R          | –    | R         |
| Wait or sleep               | R    | –      | –    | –       | –     | –          | –    | W         |
| `outcome`                   | –    | W      | R    | R       | –     | W          | R    | R         |
| Error handling              | W    | W      | W    | W       | –     | –          | –    | W         |
| Background issue or landing | W    | W      | W    | W       | W     | W          | W    | W         |

After: a step is handed only what its row marks. One that needs another step gets that function, not its state, so `startWork` shows no disk or cleanup. The old `fill` row is now `fill`, `waitUntilReady`, `readQueue`, `choose` and `start`.

| Step                     | stop | outage | disk | cleanup | slots | issue loop | jobs | run notes |
| ------------------------ | ---- | ------ | ---- | ------- | ----- | ---------- | ---- | --------- |
| `startUp`                | –    | W      | –    | –       | –     | W          | –    | W         |
| `getReady`               | R    | W      | –    | –       | R     | –          | –    | R         |
| `startWork`              | R    | W      | –    | –       | R     | –          | –    | W         |
| `fill`                   | –    | W      | –    | –       | R     | –          | –    | –         |
| `waitUntilReady`         | R    | W      | W    | R       | –     | –          | –    | –         |
| `readQueue`              | –    | –      | –    | –       | –     | W          | –    | –         |
| `choose`                 | R    | –      | –    | –       | R     | W          | R    | –         |
| `start`                  | R    | –      | –    | –       | W     | –          | R    | –         |
| `takeStock`              | R    | R      | –    | –       | R     | R          | –    | R         |
| `decideNext`             | –    | –      | –    | –       | –     | –          | –    | –         |
| `waitOrStop`             | R    | R      | –    | –       | R     | –          | –    | W         |
| `recoverPass`            | –    | –      | –    | –       | –     | –          | –    | W         |
| `endOnFault`             | W    | –      | –    | –       | –     | –          | –    | R         |
| `finish`                 | –    | W      | –    | –       | –     | W          | –    | –         |
| `outcome`                | –    | R      | R    | R       | –     | R          | R    | R         |
| `work`, `land`, `attend` | W    | W      | –    | –       | W     | W          | W    | –         |
| `sweep`                  | –    | W      | –    | W       | R     | –          | W    | –         |
