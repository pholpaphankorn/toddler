# The run loop is a flow of functions, not a class

A run is a flow: start up, get ready, start work, decide what comes next, repeat, stop. It was a class, `Runner`. Its steps already sat in their own files, but the state stayed on the class, so every step could read and change all of it.

1. **The loop is functions.** `run()` is the loop, and each step of it is a function in a file of its own.
2. **A run is built from parts.** A part hides its state and its wiring, and shows a small interface. To read one part, you need only the interfaces of the others.
3. **A part's type names the other parts it may use**, and it is handed them whole. Only the loop gets them all.
4. **`createRun()` builds the parts and returns them whole.** The session, the commands and the tests call the part that owns what they need, such as `run.control.stop()`.
5. **Deciding is kept apart from doing.** `decideNext` takes facts and returns one answer.
6. **Behaviour stays the same**, failures included.

This replaces the part of [spec 15](../../.sandcastle/specs/15-readable-layout/spec.md) that kept `Runner` as one class. Its rule that no helper receives the whole class stands.

## What changed on the way

The first version turned the class into functions but kept the wiring in one place. These decisions changed:

| First version                                                   | Now                                                                         |
| --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| A step got only what it uses, in a set of arguments made for it | A part's type names the other parts it may use; only the loop gets them all |
| Only the outage state was hidden; the rest was plain data       | Every part hides its state; only the saved jobs are plain data              |
| `createRun()` returned a list of 37 members                     | `createRun()` returns the parts whole                                       |

Why: `createRun()` took 31 flat options and built about 25 sets of arguments by hand. That pulled attention away from the flow, which was the point of the change.

Considered and dropped:

- **One set of arguments per function.** It says exactly what a function uses, but each set has to be built somewhere, and that is how `createRun()` grew.
- **A folder for each box of the loop.** The boxes share one record of what the run keeps between passes, so their folders would only have passed it on. They are files in `loop/` instead. The steps in `issues/` are files for the same reason.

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

After: each part is a folder that hides its own state and wiring. `createRun()` builds the parts, and only the loop is handed all of them.

```mermaid
flowchart TB
  cli["wiring.ts"] --> create["createRun()<br/>builds the parts and the loop"]
  session["run-session.ts"] -->|"run()"| loop["loop/<br/>run() and its steps"]
  session -->|"stop, sweep, wait"| parts
  create --> loop
  create --> parts
  loop -->|drives| parts
  subgraph parts["Parts: each hides its state and its wiring"]
    control["control/<br/>stop, deadline,<br/>what is going on"]
    outage["outage/<br/>offline, rate limit,<br/>backoff, shared budget"]
    workspace["workspace/<br/>disk checks, sweep,<br/>cleanup"]
    agents["agents/<br/>stage calls, logins,<br/>prompts"]
    backlog["backlog/<br/>base, candidates,<br/>resume"]
    issues["issues/<br/>choose, start, work,<br/>land"]
    beside["landing/, finders/, planning/<br/>beside runner/"]
  end
```

The parts are folders of `src/orchestration/runner/`, except the three beside it. `Landing` and `PlanningGate` are still classes with a few public fields, such as the landings held up by uncommitted edits. Each folder's `index.ts` says what the part shows, and the other parts import only that. Code outside `runner/` imports only `runner/index.ts`, which re-exports what that code needs.

Two things are shared and hide nothing: the `Project` (`project/`: what never changes during a run, such as the config, the clock and git) and the saved jobs. Each is handed over by name to the parts that use it.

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

After: four boxes, each a file of `loop/` named like it. The order of the work is the same.

```mermaid
flowchart TB
  start["startUp"] --> ready["getReady<br/>online, merges checked, landed work cleaned,<br/>new plan between batches"]
  ready --> work["startWork<br/>fill the free slots"]
  work --> next{"decideNext"}
  next --> act["waitOrStop"]
  act -->|"Go again, at once or after a wait"| ready
  act -->|Stop| stop["finish, outcome"]
```

Inside `startWork`:

```mermaid
flowchart LR
  may{"May work start,<br/>and is there time?"} -->|Yes| until["workspace.ready()<br/>online, enough disk"]
  until -->|Ready| base["Read the base"] --> read
  subgraph fill["issues.fill()"]
    read["readQueue"] --> choose["choose"] --> begin["start"]
  end
  begin --> idle{"Issues idle and<br/>nothing ended?"}
  idle -->|Yes| finder["finders.startDue()"] --> done["Done"]
  idle -->|No| done
  may -->|No| done
  until -->|"Cut short"| done
```

A run without the implement-review loop skips `issues.fill()`. While a finder is running it starts nothing; otherwise it reads quota again and may start one.

- `getReady` waits to be online, rechecks merges, cleans up landed work and, when nothing is being worked on, plans the next batch.
- `startWork` answers whether the pass must start over (it was offline or rate limited), and how much work had ended when it began.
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
| `fill`: `workspace.ready()`                                               | Low disk waits. Free space cannot be read → level 3                                                                                                       | Mostly       |
| `fill`, `readQueue`: read base, list issues                               | Level 1                                                                                                                                                   | Mostly       |
| `fill`, `readQueue`: `git rev-parse`, load the tracker's view of the base | Level 3, or level 2 for a disk failure                                                                                                                    | No           |
| `readQueue`: quota read                                                   | That provider sleeps                                                                                                                                      | Yes          |
| `readQueue`: checks for one issue                                         | Offline → level 1; rate limit sleeps; other errors back off for that issue; login or 1 h → level 3                                                        | Mostly       |
| `choose`: ranking                                                         | Releases every reservation, then level 3                                                                                                                  | No           |
| `start`: an issue or landing, in the background                           | The issue needs attention. Offline, it is picked up again later. Disk waits and retries. A host error is recorded and surfaces in the next pass → level 3 | Mostly       |
| `fill`: start a finder                                                    | Its issue read → level 1. A failed session is logged; other errors are recorded like an issue's                                                           | Mostly       |
| `waitOrStop`: wait for running work                                       | Background work never rejects here; a failed quota poll puts the provider to sleep                                                                        | Yes          |
| `waitOrStop`: wait or sleep                                               | An interrupt ends it early; not a failure                                                                                                                 | –            |
| `finish`                                                                  | Failed base re-read is logged                                                                                                                             | –            |
| `outcome`                                                                 | Not caught: `run()` rejects, and `run-session.ts` logs "run ended" and rethrows                                                                           | No           |

Level 1 is caught in `startWork`, level 2 by `recoverPass` and level 3 by `endOnFault`.

With no forge, or in `toddler plan`, reads are not retried, so level 1 does not apply.

Two rules keep this true:

- `choose` hands over live quota reservations. Nothing may await or throw between its return and `start` tracking each issue, or a reservation leaks. That is why the reads sit in `readQueue`, before it. `choose` releases what it took when the ranker fails or the deadline is too close.
- Level 1 covers all of `fill`, because starting a finder reads issues too.

## What uses what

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

After: the steps of the loop share one record of all the parts, so the question moves to the parts. Each row is a part and shows which other parts its own input type names. `createRun()` passes a part everything built before it; the type is what limits which of it the part can use, and the typecheck enforces that. The rows are in the order the parts are built.

| Part         | control | activity | outage | jobs | workspace | agents | backlog | landing | finders | planning | issues |
| ------------ | ------- | -------- | ------ | ---- | --------- | ------ | ------- | ------- | ------- | -------- | ------ |
| `control/`   | –       | –        | –      | –    | –         | –      | –       | –       | –       | –        | –      |
| `outage/`    | R       | –        | –      | –    | –         | –      | –       | –       | –       | –        | –      |
| `workspace/` | R       | R        | W      | W    | –         | –      | –       | –       | –       | –        | –      |
| `agents/`    | R       | –        | –      | –    | W         | –      | –       | –       | –       | –        | –      |
| `backlog/`   | –       | R        | W      | W    | W         | –      | –       | –       | –       | –        | –      |
| `landing/`   | R       | –        | W      | W    | W         | R      | –       | –       | –       | –        | –      |
| `finders/`   | R       | W        | W      | W    | –         | W      | –       | –       | –       | –        | –      |
| `planning/`  | R       | –        | W      | W    | –         | W      | W       | –       | –       | –        | –      |
| `issues/`    | W       | W        | W      | W    | W         | W      | W       | W       | –       | W        | –      |
| `loop/`      | W       | R        | W      | R    | W         | W      | W       | W       | W       | W        | W      |

- `activity` is the record of what is working, landing or finding. It lives in `control/` and uses no other part.
- Every part is also handed the `Project`, except `activity`.
- The scheduler, which knows the quota and hands out reservations, is built before `outage/`. `outage/` and `agents/` are handed it; the others reach it through `agents/`.
- `landing/` only asks `agents/` to run the project's checks, which changes nothing there.
