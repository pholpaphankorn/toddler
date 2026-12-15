# Small wins

## Problem Statement

toddler runs unattended overnight, but several small gaps still get in the way:

- Setting up a repository for toddler on GitHub or GitLab means creating the labels by hand. Missing ones only show up later, in `toddler doctor`.
- When a run finishes or an issue needs a person, nothing gets the person's attention. A run can sit finished in a terminal window for hours.
- A model that runs out of quota or hits a provider limit stops its stages. The other models the person configured are not used, so the stages wait for the whole provider to reset.
- Setting up install, format and verify commands means reading the codebase and guessing them. A wrong guess only shows up in the first run.
- toddler does not keep a record of how long each issue took: when it was picked, how long each stage ran and with which model, how long it waited for quota or for landing, and when it landed. Without that record, no time estimate can be built from real history later. Adult issues, which a person does, are not recorded either.
- The README describes toddler as a personal workflow that leaves a pull request for a grown-up to accept. That no longer matches what toddler does, and it does not explain the nightly routine: decide and write issues in the day, run `toddler` at night, leave the terminal and Mac on.

## Solution

Six small changes, each shipped as its own issue. Together they make setup complete, attention reach the person, quota stops cost less, the commands get filled in from the codebase, and a history of real timings starts to build. The README is rewritten last so it describes what shipped.

- `toddler setup` creates any missing labels that toddler uses on the forge.
- A run that ends, or an issue that needs attention, rings the terminal bell. On macOS, Terminal and iTerm also bring their window and tab to the front. If that can't be done, the run carries on.
- A role's model for a provider can be a list. A stopped model's stages move to the next model in the list.
- `toddler init` asks an agent to propose install, format and verify commands. Each runs once in a sandbox, and only the ones that pass are written.
- toddler records a timing history per issue, kept for a later time estimator.
- The README is rewritten around "Issue is all you need": an automated agentic workflow for software development that runs unattended and lands its own work.

## User Stories

1. As a person setting up a GitHub repository, I want `toddler setup` to create the `toddler`, `parallel-safe`, `adult`, `blocked` and `on-hold` labels when they are missing, so that I don't create them by hand.
2. As a person setting up a GitLab repository, I want `toddler setup` to create the same labels, so that the setup works the same on both forges.
3. As a person re-running `toddler setup`, I want labels that already exist left as they are, so that my colours and descriptions aren't overwritten.
4. As a person whose label creation fails, I want setup to say which label failed and carry on, so that the rest of the setup still happens and `toddler doctor` shows what is still missing.
5. As a person who left toddler running overnight, I want the terminal bell to ring when the run ends, so that I notice it finished.
6. As a person whose issue needs attention, I want the terminal bell to ring when it is raised, so that I notice it without watching the screen.
7. As a person on macOS using Terminal, I want the window and tab that run toddler brought to the front when it stops or needs attention, so that I can act at once.
8. As a person on macOS using iTerm, I want the same as in Terminal, so that the behaviour is the same in both terminal apps.
9. As a person using another terminal app, I want the bell to still ring, so that I get at least the sound.
10. As a person whose Mac refuses toddler permission to control the terminal, I want the run to carry on and the reason written to its log, so that the run is never blocked by a missing permission.
11. As a person who started toddler with its output going nowhere, I want no bell and no window change to break the run, so that unattended runs never fail on the notification.
12. As a person who configures a list of models for a provider, I want each stage to use the first model that isn't stopped, so that a quota limit on one model doesn't stop the work.
13. As a person whose first model reaches its quota, I want its stages to move to the next model in my list and continue there, so that the run keeps moving while the first model resets.
14. As a person whose model hits a provider usage limit, I want that model stopped and the next one used, so that the limit doesn't stall the issue.
15. As a person who has a single model per provider, I want the config to work as it does now, so that I don't have to change existing config.
16. As a person reading `toddler plan`, I want each role's model order and the model in use shown, so that I can see what the run will do.
17. As a person who writes an empty list, a duplicate, or a non-text model, I want the config refused with a clear error, so that a typo doesn't silently change the models.
18. As a person running `toddler init` in a new repository, I want toddler to propose install, format and verify commands from the codebase, so that I don't have to work them out.
19. As a person whose proposed commands are wrong, I want each command run once in a sandbox and only the ones that pass written, so that a bad guess never reaches my config.
20. As a person with commands already set in my config, I want `toddler init` to leave them alone, so that my own choices are kept.
21. As a person whose machine has no usable agent when I run `toddler init`, I want init to finish writing the config and say the commands were not proposed, so that setup is never blocked on the agent.
22. As a person who plans work, I want toddler to record when each issue was picked, so that I can later see how long issues wait before work starts.
23. As a person who plans work, I want each stage's start and end recorded with its provider and model, so that a time estimate can later tell how long each kind of work takes.
24. As a person who plans work, I want the time spent waiting for quota and for landing recorded with its reason, so that waiting isn't counted as work.
25. As a person who plans work, I want the time an issue landed recorded, so that the record shows when each piece of work finished.
26. As a person who keeps issues for myself, I want the open and close times of adult issues on the forge recorded, so that the history includes the work a person does.
27. As a person whose timing record fails to write, I want the run to carry on and the failure logged, so that recording never stops work.
28. As a person reading the README, I want it to begin with "Issue is all you need" and say how the nightly routine works, so that I know what to do each day and each night.
29. As a person reading the README, I want it to say that toddler runs unattended and lands its own work, so that I don't expect to accept each change by hand.
30. As a person reading the README, I want it to describe toddler as an automated agentic workflow for software development, so that it doesn't read as one person's setup.
31. As a person reading the README reference sections, I want every setting, command and label to match what toddler does, so that I can rely on them.

## Implementation Decisions

- **Setup labels.** On GitHub and GitLab, `toddler setup` lists the repository's labels and creates each configured label that is missing: `issueLabel`, `parallelLabel`, `adultLabel` and each name in `blockedLabels`. Existing labels are left untouched, with their colour and description. A creation failure is written to setup's output by label name and setup goes on to its next step. The `Issue label` row in `toddler doctor` stays the check for a missing label. The files tracker and `forge: "none"` create nothing.
- **Bell and window.** A run end rings the bell, and so does each issue newly marked as needing attention. The bell is the terminal's own BEL character, written to the terminal the run is attached to; with no terminal attached, nothing is written. On macOS only, toddler also activates Terminal or iTerm2 and selects the window and tab whose terminal device is the run's. Other terminal apps get the bell only. Each step can fail (a non-macOS system, an app that isn't running, a tab that has closed, the macOS Automation permission refused): the failure is written to the run log and the run carries on. The first time macOS asks for permission to control Terminal or iTerm, the person grants it in System Settings. toddler does not request that permission itself and does not change system settings.
- **Model lists.** `roles.<role>.models.<provider>` accepts either one model name, as now, or a non-empty list of distinct names for that provider, in preference order. A stage uses the first model in the list that is not stopped. A model stopped by its quota (the per-model weekly bucket, as now) or by a provider usage-limit error from its CLI is stopped the same way; its stages go to the next model in the list. The stop lifts by the rule that already applies to quota stops. A stop from a usage-limit error lifts at the reset time the CLI reports, or after 30 minutes when it reports none. When every model in a provider's list is stopped, the provider is stopped and the ranking moves to the next provider, as now. The implementer stays with its model while it is available, as now. The README's "no automatic model substitution" rule is replaced by this rule. `toddler plan` shows each role's models in order and the one in use. Config validation refuses an empty list, a duplicate name, and a name that is not text. Model names are not checked against a provider's catalogue, as now.
- **Init commands.** After it writes the config, `toddler init` asks an agent in a sandbox to read the codebase and propose install, format and verify commands. It uses the implementation role's first available provider and model. Each command must be one line. A command the agent does not propose, or that is already set in the config, is not run. The commands run once each, in the order install, format, verify, in one fresh sandbox checkout of the repository's current commit, with the configured command timeout. A command that exits 0 is written to the config; one that fails or times out is not written, and init prints its last output lines. A later command still runs after an earlier one fails. If no provider is available, init finishes the config without the proposals and says so. The written commands are included in init's commit with the config.
- **Timing history.** toddler appends one line per event to a timing history in the project's local state folder. The history is not committed and cleanup never deletes it. Each line has the issue number, the time in UTC milliseconds, and the event: `picked`; `stage-start` and `stage-end` with the role, provider and model; `quota-wait-start` and `quota-wait-end` with the reason; `landing-wait-start` and `landing-wait-end`; and `landed`. For a forge adult issue, toddler also records `opened` and `closed`, read from the forge when it first sees the issue and when it sees the issue closed. Files-tracker adult issues record no open or close times. A failure to write the history is logged and never stops a run.
- **README.** The README is rewritten in its opening and framing sections, and its reference sections are brought up to date with the five features above. Its title line is "Issue is all you need". The nightly routine is described in the order a person does it. The landing rule is described as toddler's own act, with the review agent and the forge's own required approvals still as they are.

## Testing Decisions

- Test external behaviour only. Each test drives the interface a person or a caller uses, and asserts what it produced: the labels created, the bell written, the models chosen, the commands written, the lines recorded.
- **Setup labels.** Test on the forge test doubles that already exist: a repository with some labels present creates only the missing ones, a second setup creates nothing, and a failed creation is reported by name and setup finishes. Prior art: the forge tests and `tests/gitlab.test.ts`, and the label test `tests/labels-exact.test.ts`.
- **Bell and window.** The bell is tested by capturing what a run writes to its terminal. The window and tab step is tested with a fake `osascript` and a fake terminal device, covering the Terminal and iTerm cases, a missing app, a closed tab and a refused permission (the run still completes). A person checks it by hand on a real Mac with Terminal and iTerm, in its own adult issue. Prior art: `tests/logtail.test.ts` for log output, `tests/dead-run.test.ts` for runs that end.
- **Model lists.** Test the config: a string, a list, an empty list, a duplicate and a non-text name. Test the stage choice with the quota and provider stops from `tests/scheduler.test.ts` and `tests/stage.test.ts`: the first model stops, its stage goes to the second; all stopped, the provider is stopped. Prior art: `tests/roles-config.test.ts`, `tests/polling.test.ts`.
- **Init commands.** Test with the fake agent from `tests/runner-fixture.ts`: a passing command is written, a failing one is not, a set field is left alone, a timed-out command is not written, no provider means config only. Prior art: `tests/kit.test.ts` for writing and committing the config.
- **Timing history.** Test by running a fake run and reading the history lines: one line per event, in order, with the provider and model, the waits with reasons, `landed`, and forge adult `opened` and `closed`. A failure to write does not stop the run. Prior art: `tests/time-limits.test.ts`, `tests/overnight.test.ts`.
- **README.** No automated test. Each reference row is checked by hand against the code it describes and the result is recorded in the issue.

## Out of Scope

- The time estimator and any time shown in `toddler plan`. This spec only records history.
- Terminal apps other than Terminal and iTerm for window focus. They get the bell only.
- Requesting macOS permissions, or changing system settings.
- Timing history for files-tracker adult issues, which have no forge times.
- Changing the default models in `roles.<role>.models`.
- Choosing an alternative provider for a stage beyond the existing ranking.
- Renaming the project. The open fork pull request that renames it (PR #20) would conflict with the README issue. Coordinate that before the README issue lands.

## Further Notes

- The six issues are numbered 187 to 192. Issues 187 and 188 touch separate areas and are marked `parallel-safe`, so they can run beside each other. The other three run alone, and the README issue waits for all five features.
- Issue 310 is the check by hand of the bell and window step on a real Mac with Terminal and iTerm. It is an `adult` issue for a person and waits for 188. The README issue waits for 188 itself, not for this check.
- The readability refactor is the next spec after this one.
- The time history is the data source for a later estimator, so it ships early.
