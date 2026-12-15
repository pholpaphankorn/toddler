# Readable layout

## Problem Statement

toddler's agents have built most of its code, and phol needs to read it to catch up on what was built. Several files now hold more than one job, so reading one file means holding several responsibilities at once:

- `runner.ts` is about 1,540 lines. It runs the loop and the fill pass, backs off when the forge fails, waits for disk space, sweeps worktrees at startup, builds prompts, renews provider logins, runs each issue through its stages and cleans up landed issues.
- `forge.ts` is about 1,200 lines and holds three forges (GitHub, GitLab and none), the shared fetch lock and error handling, and the function that picks a forge from config.
- `stage.ts` is about 830 lines. One class runs the sandbox, the agent, the checks after the agent, formatting, and verify.
- `landing.ts`, `quota.ts`, `config.ts`, `main.ts` and `tracker.ts` each mix two or more jobs, and `policy.ts` holds issue readiness, review verdicts and ranker loading under one name the glossary does not use.

Spec 11 split the code by deep modules and left those files whole, because its goal was the seams between modules. Its modules are now clear. What is missing is a layout a person can navigate: one responsibility per file, folders named for those responsibilities, and a map that says where each piece lives.

## Solution

Split the large files into folders, one responsibility per file. Each folder has one front file, `index.ts`, that other code imports. Every move changes no behaviour: the moved code stays as it was, apart from its import paths and a one-line purpose comment at the top. Each move is one issue, the issues run one after another, and each is checked by the existing test suite.

The captain sees the proposed tree on a card before any issue is written. Alongside the tree, the spec adds an architecture map, names from the glossary, tests that sit beside the code they test, and a one-line purpose comment per file.

## User Stories

1. As phol, I want each file to hold one responsibility, so that I can read one file and know what it does.
2. As phol, I want folders named for their responsibility, so that I can find where the sandbox work of a stage lives.
3. As phol, I want each folder's front file to be the one other code imports, so that I see a folder's interface first.
4. As phol, I want an architecture map that says what each file owns and what it leaves to others, so that I can catch up on what an agent built without opening every file.
5. As phol, I want file and folder names taken from `GLOSSARY.md`, so that the code and the docs use one set of words.
6. As phol, I want each test to sit beside the code it tests, so that I can find the test for a file.
7. As phol, I want each move to leave the moved code unchanged, so that I can check a move by its diff.
8. As phol, I want each file's first line to say what it owns and what it leaves to others, so that I know a file's job before reading it.
9. As phol, I want a test that fails when code reaches into another folder's internal files, so that the layout stays as it was built.
10. As a person reviewing the moves, I want each move to run alone, so that I can review each change in turn and see which one broke anything.

## Implementation Decisions

- **Deep modules stay deep.** A large file becomes a folder. A class whose state is shared (Runner, Stage, Landing, Quotas, the Tracker and each Forge) stays one class, in its folder's front file. Helpers that need some of that state get a small object holding only the state they use, or plain functions with explicit inputs. Landing's narrow collaborators (spec 11, candidate 5) are the model. No helper receives the whole class.
- **Front file.** Each folder has an `index.ts`. Code outside the folder imports only that file. Code inside the folder may import its siblings.
- **One job per file.** A file holds one of: a group of types, one class and its helpers, or one set of functions for one job. A file over about 400 lines is a prompt to ask whether it holds two jobs. That is a review guideline, not a rule the build enforces.
- **Purpose line.** The first line of every file is a short comment saying what the file owns and what it leaves to other files. It is a decision record, so it says the boundary, not the file's name.
- **Architecture map.** `docs/architecture.md` lists each file under `src/` with its purpose, what it does not own, and the folder it sits in. It also states the layers: the command line calls the runner; the runner calls landing, stage, forge, quota and the providers; those call the leaf modules. Each move updates the map for the files it moves.
- **Names.** Files and folders use glossary words where one fits. `fill.ts` becomes `fill-pass.ts` (the glossary's **Fill pass**). `policy.ts` dissolves into `issues/`, `review/` and `rankers/`. `session.ts` becomes the run's session, log and lock under `cli/`.
- **Order.** Leaf modules move first, then their callers. A move changes imports only at its own level, so each issue touches a bounded set of files. Runner moves last, because it imports everything else.
- **Import order.** `src/providers/index.ts` is loaded first where the existing cycle through `claude` needs it. Moves keep that order, as `scripts/smoke-overnight.ts` already relies on it.
- **Tests.** A test file moves beside the module it tests most: `tests/<folder>/<file>.test.ts`. Tests that run whole flows (the workflow, overnight, offline and dead-run tests) move to `tests/flows/`. Shared helpers stay in `tests/fixtures/` and in the root helpers. The test script finds tests in folders, so the glob in `package.json` changes from `tests/*.test.ts` to a quoted recursive pattern. Node 22.18 (the engines minimum) reads that pattern.
- **Scripts.** Imports in `scripts/` follow the moves.
- **Moves recorded in the PR.** Each issue's pull request story lists its old and new paths, so a reader can follow a file's history.
- **Proposed tree.** The tree below is the decision this spec asks phol to approve. It is a prototype snippet, which the template allows, because it states the layout better than prose.

```
src/
  main.ts                 entry point: reads the command and hands it to cli/
  cli/
    index.ts              runs the command named on the command line
    init.ts               toddler init
    doctor.ts             toddler doctor
    setup.ts              toddler setup: kit, forge and provider sign-ins
    run.ts                builds the Runner for run and plan, with its Stage
    run-session.ts        one run's lock, log and end-of-run summary
    run-log.ts            the run log file
    run-lock.ts           the lock that keeps two runs out of one project
    skill.ts              toddler skill <name>
    smoke-forge.ts        toddler smoke forge
  config/
    index.ts              Config, loadConfig, configPath, modelsForProvider
    defaults.ts           the defaults and the effort table
    validate.ts           the refusals for config values
  runner/
    index.ts              Runner: the run loop, the fill pass, sleeping
    issue.ts              one issue through its stages and landing
    outage.ts             forge failures, backoff and offline waits
    disk.ts               free-space checks and waits
    sweep.ts              startup sweep, worktrees and cleaning landed issues
    prompts.ts            prompts, skill instructions, context and merge fix notes
    logins.ts             provider login renewal
    candidates.ts         which issues may start
  stage/
    index.ts              Stage: run an agent in a fresh sandbox, verify a SHA
    errors.ts             HostError, StageFailure, timeouts, a broken worktree
    sandbox.ts            create, run commands in and tear down the sandbox
    agent-run.ts          build, stream and read the limit lines of an agent
    checks.ts             checks after the agent: dirty tree, reviewer commits, merge fix ancestry
    verify.ts             run verify and keep the output's tail
  landing/
    index.ts              Landing: land and recheck
    follow.ts             the state machine across one request
    host-merge.ts         the host's merge of the base, and the chain proof
    merge-fix.ts          merge fix rounds
    deliver.ts            pushing the delivered SHA and closing
  forge/
    index.ts              the Forge interface and connect()
    request.ts            opening or finding the request for a branch
    fetch.ts              fetching the base, one fetch at a time
    push-remote.ts        checks the push remote
    errors.ts             forge errors and how they are classified
    github.ts             GitHubForge and its own calls
    gitlab.ts             GitLabForge and its own calls
    none.ts               NoneForge: local fast-forward, no request
  tracker/
    index.ts              the Tracker and Spec interfaces
    files.ts              FilesTracker: specs and issues as files in the repo
  quota/
    index.ts              Quotas: readings, stops and what is available
    engine.ts             stop conditions and thresholds
    reading.ts            reads a provider's usage, throttled
  providers/
    index.ts              registry: provider name to adapter
    adapter.ts            the ProviderAdapter interface and LimitSignal
    shared.ts             unchanged
    claude/               usage, login and the adapter
    codex/                usage, login, rpc and the adapter
  rankers/
    index.ts              loadRanker and the built-in rankers
    balanced.ts           unchanged
    most-quota.ts         unchanged
  issues/
    index.ts              Issue, labels and readiness
  review/
    verdict.ts            the review report's verdict
  sandbox/
    agent.ts              the private-home agent and stop signals
    sweep.ts              the sandbox sweep
  kit/
    index.ts              writes and commits the planning kit
    block.ts              the marked block in agent files
    templates.ts          the spec and issue templates
  scheduler.ts            unchanged: slots, reservations and sleep
  fill-pass.ts            the fill pass (renamed from fill.ts)
  plan.ts                 unchanged
  jobs.ts                 unchanged: the job record and its store
  outcome.ts              unchanged: the run outcome and its summary
  logtail.ts              unchanged
  process.ts              unchanged
  skills.ts               unchanged
```

## Testing Decisions

- No test is added or rewritten for behaviour. Every move is checked by the existing suite: `npm test`, `npm run typecheck` and `npm run format:check`, all green after each issue.
- **Moved code.** A reviewer checks each move with `git diff -M`: the moved code is unchanged apart from import paths and the purpose line. Anything else in the diff is named in the pull request.
- **Test layout.** Each moved module's tests move with it into the matching folder. A test's assertions do not change. Its imports do.
- **Structure test (added by the captain's approval; issue 229).** A test that fails when code outside a folder imports a file other than the folder's `index.ts`. Its intent is the readability goal above. Its fixture is the real `src/` tree. It fails on a fixture that breaks the rule, so it can fail. It is the one place where the test reads source imports, because the rule is about imports and no behaviour expresses it.
- **Gate.** The whole suite runs after each issue, because each issue is a move that can break any caller.

## Out of Scope

- Behaviour changes of any kind. A run does the same thing before and after every issue.
- Renaming exported functions or types. Only files and folders are renamed, and only `fill.ts` gets a new name.
- Splitting `logtail.ts`, `scheduler.ts`, `plan.ts`, `outcome.ts`, `jobs.ts`, `process.ts`, `skills.ts` or `smoke-forge.ts`. Each already holds one job.
- The planning kit templates' text, and the README. The README names no source file.
- The line references in the dated research notes under `docs/research/`. They describe the code as it was when written.
- Spec 11's decisions. This spec changes where code lives, not how modules are seamed.

## Further Notes

- Spec 14 comes first: every issue here lists the spec 14 issues (187 to 192) in `blocked_by`, and the first readability issue waits for all of them.
- Vocabulary: [GLOSSARY.md](../../../GLOSSARY.md). Spec 11 chose the deep modules this spec keeps. Its issue list ends at 140, and its cards are the record of why each module has the shape it has.
- The issues this spec writes are numbered from 200. Each one lists the one before it in `blocked_by`, and none is labelled `parallel-safe`, so each runs alone.
