# Architecture map

One row per file under `src/` as it is today. **Import rule:** code outside a folder imports only that folder's `index.ts`, never another file inside it (`tests/arch/imports.test.ts` fails otherwise); a folder's `index.ts` re-exports what outsiders need. Layers, top to bottom; a file may use its own layer or those below it:

1. **Entry**: the command line.
2. **Orchestration**: runs a session, schedules work, drives stages and landing.
3. **Domain**: the decisions and records (config, jobs, quota, ranking, outcome).
4. **Adapters**: talk to a forge, a tracker, a provider or the terminal.
5. **Infrastructure**: processes, files, logs and other plumbing.

| File                            | Layer          | Owns                                                                                                                    | Leaves to others                                 |
| ------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `src/main.ts`                   | Entry          | Starting the program and reporting its last error                                                                       | Every command body                               |
| `src/cli/index.ts`              | Entry          | Command dispatch: which command body runs for the arguments                                                             | Command bodies                                   |
| `src/cli/init.ts`               | Entry          | `toddler init`: first config and proposed commands                                                                      | Running stages, config rules                     |
| `src/cli/doctor.ts`             | Entry          | `toddler doctor`: running and printing the health checks                                                                | What each check does                             |
| `src/cli/sandbox-env.ts`        | Orchestration  | The environment overlay shared by sandbox stages and doctor                                                             | Rules for each overlay                           |
| `src/cli/setup.ts`              | Entry          | `toddler setup`: kit, sessions question, provider sign-in                                                               | The final health report                          |
| `src/cli/run.ts`                | Orchestration  | Sandboxed stage and Runner wiring for `run` and `plan`                                                                  | The run loop, one run                            |
| `src/cli/skill.ts`              | Entry          | `toddler skill`: printing a bundled skill                                                                               | Finding skills                                   |
| `src/cli/run-session.ts`        | Orchestration  | One run: caffeinate, signals and crashes, calling the runner, the final outcome                                         | The lock file, the log file, picking work        |
| `src/cli/run-lock.ts`           | Infrastructure | Taking the runner lock and clearing a stale one                                                                         | The run itself, the log file                     |
| `src/cli/run-log.ts`            | Infrastructure | The run log file and the report of a previous silent death                                                              | The lock, the run itself                         |
| `src/runner/index.ts`           | Orchestration  | The run loop: picking issues, stage sequence, retries, waits, probes, recovery, and repair delivery                     | Stage internals, landing, quota maths            |
| `src/runner/live-test.ts`       | Orchestration  | Runs the configured live test in a detached worktree and captures its output                                            | Finding delivery, testing session                |
| `src/runner/disk.ts`            | Orchestration  | The free-disk checks: telling a disk failure apart, waiting for space, recovering from a full disk                      | The online wait, the sweep, the cleanup          |
| `src/runner/prompts.ts`         | Orchestration  | The text handed to an agent: role prompt, skill lines, issue context, merge fix note                                    | Running the agent, choosing the stage            |
| `src/runner/logins.ts`          | Orchestration  | Renewing a provider login on the host and turning a failed stage into a StageFailure                                    | When to renew, what a failure ends               |
| `src/runner/outage.ts`          | Orchestration  | Forge outages: failures and backoff, the rate-limit sleep, polling waits, the offline waits                             | The run loop, the fill pass, what a failure ends |
| `src/runner/issue.ts`           | Orchestration  | One issue's pipeline through implementation and review up to approval, counting a failed stage against the budget       | The stage itself, landing, the run loop          |
| `src/runner/sweep.ts`           | Orchestration  | The startup sweep of leftover worktrees and branches, the worktree lookups, cleaning landed issues                      | When they run, the run loop                      |
| `src/runner/candidates.ts`      | Orchestration  | Candidate selection: which open issues may start now, the request check it asks, whether an issue is finished           | The fill pass, the run loop                      |
| `src/scheduler.ts`              | Orchestration  | Clock, reservations, when to wake and what fits in the time left                                                        | What a stage does                                |
| `src/fill-pass.ts`              | Orchestration  | One fill pass: which issues start now and why others wait                                                               | Ranking order, running the issues                |
| `src/plan.ts`                   | Orchestration  | Preview of a fill as text or JSON                                                                                       | Deciding the fill itself                         |
| `src/planning/index.ts`         | Orchestration  | The planning stage's input, validated plan and one bounded call before selection                                        | Running the agent, tracker writes                |
| `src/planning/format.ts`        | Orchestration  | Issue format validation, safe repairs, and clarification questions                                                      | Running the planner, tracker writes              |
| `src/planning/approval.ts`      | Orchestration  | Which plan changes are substantive, the one adult issue that asks and the verdict read back                             | Filing the issue, selection                      |
| `src/stage/index.ts`            | Orchestration  | One stage in a sandbox: worktree, agent call, verify                                                                    | Which stage runs next, delivery                  |
| `src/stage/errors.ts`           | Orchestration  | Host and stage failures, timeout errors, a broken worktree                                                              | Raising and handling them                        |
| `src/stage/sandbox.ts`          | Orchestration  | Creating and tearing down a sandbox, commands in it, host git, removing a worktree, unfinished git steps, an old branch | When a stage does them, the agent call           |
| `src/stage/agent-run.ts`        | Orchestration  | One agent run: building the streamed call, completion grace, limit and login lines, usage                               | The checks before and after it                   |
| `src/stage/checks.ts`           | Orchestration  | The checks after an agent: dirty tree, reviewer commits, merge fix ancestry, octopus merges                             | Running the agent, the stage order               |
| `src/stage/verify.ts`           | Orchestration  | Verifying a sha in a fresh sandbox with no agent: install retries, timeout as failure, failure output tail              | When a stage verifies, landing on failure        |
| `src/landing/index.ts`          | Orchestration  | The Landing: landing approved jobs and rechecking hand merges                                                           | Following a request, delivering                  |
| `src/landing/follow.ts`         | Orchestration  | Following one request until it lands: polling, retrying a failed delivery, the attention cases                          | Delivering, merge fix rounds                     |
| `src/landing/deliver.ts`        | Orchestration  | Delivering the exact SHA to the forge, the Tracker close and the request title and body                                 | Following the request, the host merge            |
| `src/landing/host-merge.ts`     | Orchestration  | The host merge of the base into a branch: the base, ancestry, the chain proof, the merge and its verify                 | The merge fix round, delivering                  |
| `src/landing/merge-fix.ts`      | Orchestration  | The merge fix round: the error asking for one, the round cap and job state                                              | Finding the trigger, the host merge              |
| `src/config/index.ts`           | Domain         | Config types, loading the project config, model lists                                                                   | Defaults, refusing invalid values                |
| `src/config/defaults.ts`        | Domain         | Default settings and the effort table                                                                                   | Loading, refusing invalid values                 |
| `src/config/combinations.ts`    | Domain         | The one table of valid `forge`, `issues` and `landing` combinations, shared by loading and `doctor`                     | Loading, other invalid values                    |
| `src/config/validate.ts`        | Domain         | Refusals for invalid config values                                                                                      | Loading, merging with defaults                   |
| `src/machine.ts`                | Domain         | Machine-wide shared settings file and directory                                                                         | Per-repository config                            |
| `src/forge/account-budget.ts`   | Domain         | The forge request budget shared by every run on one GitHub account: REST and GraphQL buckets, cooldown, live count      | The per-run budget                               |
| `src/jobs.ts`                   | Domain         | Job and state records, `state.json` load/save, attention errors                                                         | Running jobs                                     |
| `src/quota/index.ts`            | Domain         | The `Quotas` class: run-time stops per provider and model                                                               | Stop conditions, reading providers               |
| `src/quota/engine.ts`           | Domain         | Stop conditions, thresholds, `allowedCondition`                                                                         | Reading providers                                |
| `src/quota/reading.ts`          | Domain         | Usage windows and readings, throttled and shared reads of a provider                                                    | Deciding stops                                   |
| `src/usage.ts`                  | Domain         | The `Reading` and `Window` shapes and `validateUsage`; loads nothing, so providers and quota both use it                | Reading or deciding anything                     |
| `src/issues/index.ts`           | Domain         | The issue shape, labels and readiness                                                                                   | Fetching issues, ordering them                   |
| `src/review/index.ts`           | Domain         | The review folder's one door                                                                                            | The verdict itself                               |
| `src/review/verdict.ts`         | Domain         | The review verdict shape and parsing it from review output                                                              | Running the review, acting on the verdict        |
| `src/rankers/index.ts`          | Domain         | Ranker contract, loading built-in and project rankers                                                                   | The rankers' own ordering logic                  |
| `src/outcome.ts`                | Domain         | What a run hands back: stop reason, job standing, end-of-run summary lines                                              | Printing or storing them                         |
| `src/summary.ts`                | Domain         | The run's Markdown summary and writing it to a file                                                                     | Deciding the outcome                             |
| `src/timing.ts`                 | Domain         | When issues were picked, stages ran, waits happened and landing happened                                                | Deciding when to do any of it                    |
| `src/timing-backfill.ts`        | Domain         | Old stage logs and landing commits written into the timing history as backfilled records                                | Recording new events                             |
| `src/rankers/balanced.ts`       | Domain         | The `balanced` ranking of candidate issues                                                                              | Loading and choosing a ranker                    |
| `src/rankers/most-quota.ts`     | Domain         | The `most-quota` ranking of candidate issues                                                                            | Loading and choosing a ranker                    |
| `src/timing-similar.ts`         | Domain         | Finished issues most alike a new issue by word overlap, and the similar-issue estimate from them                        | Scoring by an agent, recording history           |
| `src/timing-score.ts`           | Domain         | Agent rubric validation, caching and similarity estimates                                                               | Running the agent, recording timing history      |
| `src/adults.ts`                 | Domain         | The adult history: reading agent session files and the time an adult spent on an issue                                  | The tracker, the timing records                  |
| `src/stream-quota.ts`           | Domain         | Quota read from rate-limit events in a provider stage streams, shared on the machine                                    | Reading provider usage                           |
| `src/forge/index.ts`            | Adapters       | The `Forge` interface, delivery types and `connect()`                                                                   | Each forge's API calls                           |
| `src/forge/errors.ts`           | Adapters       | Forge error classification and push failure types                                                                       | Running forge calls                              |
| `src/forge/push.ts`             | Adapters       | Landing by a plain push to the base, and finding that push on the base                                                  | The forge API calls                              |
| `src/forge/fetch.ts`            | Adapters       | The locked, shared base fetch                                                                                           | What is done with the fetched base               |
| `src/forge/push-remote.ts`      | Adapters       | Check that the push remote is the forge's repository                                                                    | Forge calls and delivery                         |
| `src/forge/request.ts`          | Adapters       | Pushing and opening or reusing a request                                                                                | The forge API calls                              |
| `src/forge/github.ts`           | Adapters       | The GitHub forge: requests, delivery, polling CI, applying plan changes                                                 | Shared forge types, other forges                 |
| `src/forge/labels.ts`           | Adapters       | Label setup and spec-children check shared by both forges                                                               | Each forge's API calls                           |
| `src/forge/gitlab.ts`           | Adapters       | The GitLab forge: merge requests, delivery, polling CI, applying plan changes                                           | Shared forge types, other forges                 |
| `src/forge/none.ts`             | Adapters       | No-forge local landing: fast-forwarding the base branch                                                                 | When to deliver, landing policy                  |
| `src/cli/smoke-forge.ts`        | Adapters       | Hand-run `toddler smoke forge` check against a scratch repository                                                       | Normal runs and tests                            |
| `src/tracker/index.ts`          | Adapters       | Tracker and Spec interfaces, tracker errors, and approved planning writes                                               | Reading issue files                              |
| `src/tracker/files.ts`          | Adapters       | Local files tracker: reading issues and drafts, blocking, closing, and committing repairs and approved plans            | Choosing which issue to work on                  |
| `src/tracker/plan-apply.ts`     | Adapters       | Plan change type, checking a change set whole, and rewriting `Blocked by:` and frontmatter lines                        | Reading and writing each tracker                 |
| `src/providers/index.ts`        | Adapters       | Table of provider adapters                                                                                              | Adapter details                                  |
| `src/providers/adapter.ts`      | Adapters       | LimitSignal, the limit a provider adapter reports                                                                       | Adapters, shared helpers                         |
| `src/providers/shared.ts`       | Adapters       | Types and helpers shared by providers: agent requests, skill paths                                                      | Provider-specific calls                          |
| `src/providers/claude/index.ts` | Adapters       | Claude adapter and agent construction                                                                                   | Login, usage parsing                             |
| `src/providers/claude/usage.ts` | Adapters       | Claude usage and stream limit parsing                                                                                   | Fetching usage, login                            |
| `src/providers/claude/login.ts` | Adapters       | Claude credentials, login and renewal                                                                                   | Usage, agent construction                        |
| `src/providers/codex/index.ts`  | Adapters       | Codex adapter: agent construction, limit and login signals                                                              | Login files, RPC, usage parsing                  |
| `src/providers/codex/usage.ts`  | Adapters       | Codex rate limits read into a quota reading                                                                             | Fetching them                                    |
| `src/providers/codex/login.ts`  | Adapters       | Codex local login: home, seeding, sign-in/out, auth                                                                     | Usage, RPC                                       |
| `src/providers/codex/rpc.ts`    | Adapters       | Codex app-server RPC client for account queries                                                                         | Login files, usage parsing                       |
| `src/terminal-notify.ts`        | Adapters       | Notifying Terminal and iTerm                                                                                            | When to notify                                   |
| `src/kit/index.ts`              | Adapters       | Writing and committing the planning kit `toddler setup` writes                                                          | The block text, the templates                    |
| `src/kit/block.ts`              | Adapters       | The marked toddler block in agent files                                                                                 | The templates, writing files                     |
| `src/kit/templates.ts`          | Adapters       | The spec and issue templates                                                                                            | The agent-file block, writing files              |
| `src/skills.ts`                 | Infrastructure | Finding bundled skills and linking them into a sandbox                                                                  | Deciding which skills a role gets                |
| `src/sandbox.ts`                | Infrastructure | Choosing Seatbelt or Bubblewrap, secret-free setup, doctor's sandbox row                                                | What runs inside the sandbox                     |
| `src/sandbox/index.ts`          | Infrastructure | The sandbox folder's one door                                                                                           | Agent stop, sandbox sweep                        |
| `src/sandbox/agent.ts`          | Infrastructure | Private agent home, stopping agents (host PID lookup), stop signals                                                     | The sandbox sweep, running an agent's work       |
| `src/sandbox/sweep.ts`          | Infrastructure | Stripping sandcastle's signal listeners, killing leftover processes (`/proc` and lsof sweep)                            | The private agent home, stopping the agent       |
| `src/leftovers.ts`              | Infrastructure | Finding and cleaning leftover worktrees, sandbox roots and temp directories                                             | When cleanup runs                                |
| `src/gitauth.ts`                | Infrastructure | The forge token way to git: credential helper, git identity, token checks                                               | Running git, the forge calls                     |
| `src/process.ts`                | Infrastructure | Running commands, the command type, subscription environment                                                            | What the commands are for                        |
| `src/logtail.ts`                | Infrastructure | Cutting and cleaning CI and verify output, secret removal                                                               | Fetching the logs                                |

## Test folders

Tests sit beside the module they cover, under `tests/<folder>/` for a folder under `src/`.

| Folder             | Covers                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `tests/` (root)    | Single-file modules and cross-cutting behaviour: scheduler, plan, fill pass, stream quota, sandbox, logins, timing |
| `tests/arch/`      | The import rule: outside code imports only each folder's `index.ts`                                                |
| `tests/cli/`       | Command bodies: run session, skill, forge smoke check                                                              |
| `tests/config/`    | Config roles                                                                                                       |
| `tests/fixtures/`  | Sample data: limits, ranking, smoke, state                                                                         |
| `tests/forge/`     | Forge fetch, push remote, GitHub and GitLab                                                                        |
| `tests/issues/`    | Issue labels                                                                                                       |
| `tests/kit/`       | The planning kit                                                                                                   |
| `tests/landing/`   | The Landing                                                                                                        |
| `tests/providers/` | Claude and Codex adapters                                                                                          |
| `tests/quota/`     | Quota readings                                                                                                     |
| `tests/rankers/`   | Ranker loading and orderings                                                                                       |
| `tests/runner/`    | The run loop: forge failures, cooldowns, offline waits                                                             |
| `tests/sandbox/`   | Agent stop and sandbox sweep                                                                                       |
| `tests/stage/`     | Stages                                                                                                             |
| `tests/tracker/`   | Tracker base and files tracker                                                                                     |

Helpers used across tests (`bubblewrap.ts`, `seatbelt.ts`, `native-sandbox.ts`, `runner-fixture.ts`, `landing-repo.ts`, `quiet-console.ts`) live in the `tests/` root.

Secrets: a secret reaches a sandbox only through the setup command's stdin into a private `0600` file, never a command line, an environment export, a toddler flag, a git remote URL or `.git/config` (see `hostOnlyVariables` in `src/sandbox/agent.ts`).
