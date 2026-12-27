# Issue is all you need

toddler is an automated agentic workflow for software development, built on
[Sandcastle](https://github.com/mattpocock/sandcastle). You write the issues; toddler
builds them. It is a CLI: `cd` into a project and run it there. It works the project's
labeled issues (GitHub, GitLab, or markdown files in the repo) with Codex and Claude Code
inside sandboxes (Seatbelt on macOS, Bubblewrap on Linux and WSL2), has a separate review agent approve each change, and
lands it on its own: through a pull or merge request that auto-merges, or a local
fast-forward. It runs unattended; no one has to accept each change.

On macOS, run from a normal terminal: Seatbelt cannot nest inside the Codex app's own
sandbox. On Linux, Bubblewrap needs user namespaces; `toddler doctor`'s `Sandbox` row
says whether it works and prints the fix. The runner never falls back to unsandboxed
execution. To run headless on a Linux machine, in Docker or in GitHub Actions or GitLab
CI, see [Run on a Linux or cloud server](#run-on-a-linux-or-cloud-server).

## The nightly routine

1. **In the day, decide and write issues.** Say what is wrong and what done looks like,
   label each `toddler` (see [Planning kit](#planning-kit)), and mark which can run
   side by side.
2. **At night, run `toddler`** in the project.
3. **Leave the terminal and the Mac on.** The screen may lock; the run keeps the Mac
   awake with `caffeinate` (on AC power) and carries on. When quota runs out it sleeps
   until the reset.
4. **In the morning**, the terminal bell has rung and, in macOS Terminal or iTerm, the
   window is in front. The run summary lists every issue that needs attention and why;
   the rest has landed.

That is the routine on a laptop. On a Linux server or in CI, a schedule starts the run
instead; see [Run on a Linux or cloud server](#run-on-a-linux-or-cloud-server).

## Why "toddler"?

Picture a toddler at the beach building a sandcastle:

- **It stays in the sandbox.** Each agent works in its own fresh worktree inside a
  Seatbelt (macOS) or Bubblewrap (Linux) sandbox. It can make as much mess as it likes in there; the rest of your
  machine stays clean.
- **It brings its own bucket and spade.** Each role gets a small set of vendored
  skills to build with.
- **Another kid checks the castle.** One agent builds, a separate review agent checks
  it, and the `verify` command has to pass before anything leaves the sandbox.
- **It lands its own castle.** Approved work is landed by toddler itself; only the
  issues that need a person are left for one.
- **It naps when it's tired.** When quota runs low, toddler sleeps until it resets,
  then carries on where it left off.

## Install

toddler uses `@ai-hero/sandcastle` 0.14.0 from npm (pinned exactly). Node >= 22.18
runs the TypeScript directly; there is no build step.

```sh
npm install
npm link        # puts `toddler` on your PATH, pointing at this checkout
```

Keep it linked rather than packed: Node does not strip types from files under
`node_modules`, so a tarball install would not run.

### Docker

A [`Dockerfile`](Dockerfile) runs toddler on Linux in a container (Bubblewrap sandbox,
secrets via `-e NAME` or `--env-file`). See [In Docker](#in-docker) and
[docs/docker.md](docs/docker.md).

## Use it in a project

```sh
cd ~/some/project
toddler init      # writes and commits .sandcastle/config.json and .sandcastle/.gitignore; an agent proposes install, format and verify
# optionally edit .sandcastle/config.json (commit your edits)
toddler setup     # write and commit the planning kit, sign in to the CLIs, create missing forge labels, then run doctor
toddler doctor    # check sandbox, logins, quota and models
toddler skill <name>   # print a bundled skill (e.g. to-spec, to-tickets), from any folder, no config
toddler plan      # show the next stages and sleeps without starting agents (--json for scripts)
toddler           # run (same as `toddler run`)
toddler smoke [codex|claude]   # 1 tiny model call per role (uses quota)
toddler smoke forge github owner/scratch   # by hand, against a scratch repo only (see Verification)
```

`toddler init` asks an agent (the first enabled provider that is signed in) to read the
codebase and propose the `install`, `format` and `verify` commands that are still empty.
Each one-line proposal runs once in a fresh sandbox, and only the ones that exit 0 are
written to the config; a failing one is reported with its last output and left empty.
With no usable agent, init still writes the config and says the commands were not proposed.

`.sandcastle/config.json` (committed in the project):

| Key                                                       | Required     | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `forge`                                                   | no           | `github` (default), `gitlab`, or `none` (nothing is pushed).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `repository`                                              | with a forge | Forge repository `owner/name` (`init` fills it in).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `verify`                                                  | no           | Shell command that must exit 0. It runs in its own sandbox on each implementation head at the same time as that head's review, never before it; a head is approved only when both pass, and a failure discards the review's verdict and goes back to the implementer. Landing runs it again on any merge or rebuild of the base. It comes from the host config, so agents cannot weaken it. Empty or missing: no check, and only the review gates the work.                                                                                                                                                                                                                                                                                                                                        |
| `liveTest`                                                | no           | Host shell command run on a detached worktree of the landed base before the testing session. Its output tail is shared with the session; a failure produces a finding. Empty or missing: no live test.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `providers`                                               | no           | Non-empty list of enabled providers (`codex`, `claude`); defaults to both. Duplicate and unknown names are errors. Unlisted providers are not used.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ranking`                                                 | no           | `balanced` (default) scores each provider by its tighter quota (model weekly or five-hour, rounded down) divided by sessions already running plus one, best first, with a coin flip on ties. `most-quota` ignores running sessions and takes weekly then five-hour left. Any other value is a project-relative module path. Every role is ranked the same way; an implementer that is still available keeps the issue on later rounds.                                                                                                                                                                                                                                                                                                                                                             |
| `install`                                                 | no           | Shell command run in each new sandbox worktree before the agent starts, e.g. `npm ci`; must exit 0. Every stage starts from a fresh worktree with only committed files, so dependencies (including ones an earlier stage added to the lockfile) must be installed here. Empty or missing: nothing is installed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `format`                                                  | no           | Shell command run in the sandbox worktree after each implementation stage, e.g. `npm run format`; must exit 0. Whatever it changes is committed as `style: run project formatter` before `verify` and review, so formatting never depends on the agent remembering. Never run for review. Empty or missing: not run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `landing`                                                 | no           | `request` (default), `hold` or `push`; described after the file-issue notes below. Replaces `autoMerge`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `mergeMethod`                                             | no           | `merge`, `squash` or `rebase` (default: unset). With `landing: "request"` it is the method of the forge's merge call (GitHub: refused by `doctor` if the repository does not allow it; GitLab: `squash` is a flag on the merge call, `rebase` is not supported yet and `doctor` refuses it). With `landing: "push"` toddler rebuilds the branch on the base in a throwaway worktree, runs `verify` on the rebuilt commit with no agent and pushes that exact SHA; a conflict with the base is a merge fix round before the rebuild, as without the setting, and a `rebase` of a branch that already holds the base lands the reviewed tree as one commit on the base, never as merge history. Unset: a request uses the forge's default and a push lands the branch as it is. No effect on `hold`. |
| `maxMergeFixRounds`                                       | no           | Merge fix rounds per issue (default `10`): a conflict, failing CI (GitHub) or failing `verify` found while landing goes back to implement → review ahead of new issues, one round per trigger; review rejections count from 0 each round. Past it: needs attention `merge-fix-cap`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `maxFailedStages`                                         | no           | Stage failures an issue may collect in a row (default `6`; whole number, at least `1`), across both roles: a failed install or setup, an idle timeout or an agent error that is not a limit re-runs the stage. An agent error with no limit line counts only once a usage reading taken after the stage started still allows its provider. A passing stage or a new run resets the count. At the cap: needs attention `stage-failed`, with the last failure as detail.                                                                                                                                                                                                                                                                                                                             |
| `commandTimeoutMinutes`                                   | no           | Longest a sandbox command (install, setup, format, verify) may run (default `60`; whole number, at least `1`). A timed-out format or verify goes back to the implementer, an install or setup is retried, a landing verify becomes a merge fix round (it uses the `maxMergeFixRounds` budget, not `maxFailedStages`); the others count toward `maxFailedStages`. An interrupt kills running commands.                                                                                                                                                                                                                                                                                                                                                                                              |
| `stageTimeoutMinutes`                                     | no           | Longest one stage may run (default `180`; whole number, at least `1`). A stage past it is stopped, counts as one failure and re-runs with a note to finish in smaller steps.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `maxParallelIssues`                                       | no           | Most issues worked by agents at once (default `10`; whole number, at least `1`). An issue without the `parallel-safe` label runs only when nothing else runs and blocks other starts while it runs; labelled issues share the cap.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `landingTimeoutMinutes`                                   | no           | How long a request may sit waiting to land (CI unfinished, auto-merge not firing), counting only online time, before the issue needs attention as `landing-stuck` (default `180`; whole number, at least 1). Restarts on each delivery and every run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `landingPollSeconds`                                      | no           | How often landing polls each open auto-merge pull request, all of them concurrently (default `120`; below `30` is refused). Ignored with `forge: "none"`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GH_HOST` environment variable                            | no           | Selects the GitHub host used by the GitHub CLI.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GITLAB_HOST` environment variable                        | no           | Selects the GitLab host used by `glab`; otherwise `glab` uses the git remote.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `adultLabel`                                              | no           | Label of an issue meant for a person, not toddler (default `adult`). Toddler never picks an issue carrying it on any tracker, whatever its other labels, even with `issueLabel`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `readSessions`                                            | no           | `true` lets toddler read timestamps (never content) of Claude Code and Codex sessions under `~/.claude/projects` and `~/.codex/sessions` that mention an adult issue, to time it (default `false`; `toddler setup` asks once).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `issues`                                                  | no           | `"forge"` (default with a forge): labeled forge issues. `"files"` (default with none): markdown files in `.sandcastle/specs/<spec>/issues/`; files need the `toddler` label too (unlabelled files are drafts).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `roles`                                                   | no           | Per-role settings: `roles.<role>.skills` replaces the vendored skill list (`[]` disables skills), and `roles.<role>.models.<provider>` overrides a provider's model (a name, or a list of distinct names in preference order: when one is stopped its stages move to the next; see Queue and roles), and `roles.<role>.efforts.<provider>` sets its reasoning effort (codex: `low`, `medium`, `high`, `xhigh`; claude: those or `max`; each role defaults to `medium`). Omitted roles, fields, and providers keep their defaults.                                                                                                                                                                                                                                                                  |
| anything in `defaults` in `src/domain/config/defaults.ts` | no           | Overrides, e.g. `sleepAt`, `issueLabel`, `roles`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

A key this table and `defaults` do not list is refused with `unknown setting <key>`, so a misspelt or renamed key fails instead of being ignored.

Example:

```json
{
  "repository": "owner/name",
  "install": "npm ci",
  "verify": "npm test"
}
```

### Custom ranking

Set `"ranking": ".sandcastle/ranking.ts"` to load a project module. For example:

```ts
export default function rank({ candidates }) {
  return candidates.map(({ provider }) => provider).reverse();
}
```

The synchronous function receives `{ candidates }`; each available candidate has
`provider`, `model`, `reading`, and `running` (its live sessions in every role). It must return every candidate's
provider exactly once, best first. It is called only when at least two candidates
are available (`balanced` and `most-quota` are ordinary modules against this contract). Loading or ranking errors stop the run, and `toddler doctor`
checks the module.

### Local issues

With `"issues": "files"`, issues are grouped by spec:

```text
.sandcastle/specs/<spec-number>-<slug>/
  spec.md                  the spec (not worked as an issue)
  issues/<number>-<slug>.md one file per issue
```

Spec and issue numbers are both required; issue numbers must be unique across all
specs. Other files in the spec folder are ignored.
Frontmatter is optional:

```md
---
title: Fix login redirect
labels: [parallel-safe]
blocked_by: [2]
status: open
---

What is wrong and what done looks like.
```

The title falls back to the file name. An open issue blocks any issue that lists it in `blocked_by`.
After review approves a local issue, toddler adds one commit, `Close local issue N`, that sets its
`status: closed`, so the file closes when the work lands or its PR merges. Local issues work on
`toddler/local-<number>` branches, and their PRs do not say `Closes #N`.

Before anything is delivered, toddler proves that every commit on top of the reviewed one is its own:
at most that close commit, then clean merges of the base, checked by rebuilding each tree. Anything
else needs attention instead of being published.

With `"forge": "none"`, toddler runs offline and nothing is pushed. With a GitHub forge, file issues still open pull requests.

For GitLab, set `"forge": "gitlab"` and `"repository": "group/subgroup/project"` (nested groups are supported), and sign in with `glab`. GitLab issues can declare same-project blockers on lines such as `Blocked by: #12, #15`; lines can repeat. Native GitLab blocking links also count. File issues open merge requests without a closing reference.

With `"landing": "request"` (the default), toddler asks GitHub or GitLab to merge approved requests after required checks and approvals pass. GitHub uses the repository default merge method and must allow auto-merge on the repository; `toddler doctor` checks this setting. If the forge refuses, the request remains open and the issue needs attention. With auto-merge on, the run waits until the request merges; only then do issues that depend on it start. While it waits toddler polls the pull or merge request every `landingPollSeconds`: when the base moved (GitHub `BEHIND`, GitLab `need_rebase`) or conflicts, it merges the base in itself and pushes again; finished, failing CI goes back to the agents as a merge fix round with the failing check names and, for GitHub Actions and GitLab jobs, the tail of each failing log (GitLab jobs allowed to fail are left out; other CI gives a name and link); a required human review, a closed request, auto-merge turned off, or a rejected push (toddler never forces) needs attention. GitLab cancels auto-merge on every push to the source branch, so toddler turns it on again after each of its own pushes, tied to the commit it just pushed; a project that refuses the merge (for example a fast-forward-only project that will not take toddler's merge commit) needs attention. With `"landing": "hold"`, an approved pull request is polled once per run so one you merged by hand counts as landed. Set `"landing": "hold"` to leave merging to you. Set `"landing": "push"` (GitHub or GitLab) to push each approved issue's verified commit straight to the base branch with no request: a moved base is merged in by toddler (a conflict is a merge fix round), the forge issue is closed after the push, each issue keeps its own branch and worktree until cleanup, and a base that refuses the push (protected branch, hook) needs attention with the forge's words and is never forced or rebased. Valid `forge`, `issues` and `landing` combinations: any `landing` with GitHub or GitLab; with `forge: "none"` only `issues: "files"` and `landing: "request"` or `"hold"`; `toddler doctor` and config loading refuse the rest with the same message, and `doctor`'s forge row shows the landing mode. The old `autoMerge` key still loads (`true` reads as `request`, `false` as `hold`); a config with both `autoMerge` and `landing` is refused. With `forge: "none"`, approved work lands one issue at a time: when the base branch moved, toddler merges it into the issue branch in a throwaway worktree and runs `verify` in a sandbox with no agent, then moves the base branch to that exact commit (fast-forwarding it when it is checked out and its uncommitted edits do not overlap). A conflict or a failing `verify` goes back to the agents as a merge fix round (see `maxMergeFixRounds`); a checked-out base with overlapping uncommitted edits waits until they are committed or discarded.

Put stack-specific agent notes (stack, how to check changes, what not to do) in
the project's own `AGENTS.md` or `CLAUDE.md`; Claude Code and Codex read them from
the worktree. Toddler's workflow rules in the prompt take precedence over them.
Set `roles.<role>.prompt` to a non-empty Markdown file path relative to the
project root (for example, `".sandcastle/prompts/review.md"`) to replace that
role's instructions; every role (`implementation`, `review`, `testing`,
`planning`, `security` and `refactoring`) reads it. Unset roles use the bundled
prompts. To customize one, copy the `instructions.md` in the role's folder under
`prompts/` (for example
[implementation/instructions.md](prompts/implementation/instructions.md) or
[testing/instructions.md](prompts/testing/instructions.md)) and edit it. The
file is sent as written. The role's workflow rules and what toddler fills in for
each session (the base commit, the testing charters, the hotspots, the scanner
alerts, the planning skills and queue) are still appended.
Shared workflow rules live in `prompts/shared-rules.md`, with each role's own rules
in the `rules.md` beside its instructions.

The project's `.sandcastle/` also holds the ignored runtime files: `.env`, `state.json`,
`logs/`, `worktrees/` and `runner.lock`.

With forge issues, `toddler setup` creates any of these labels the repository lacks
(grey, on GitHub and GitLab alike), using the configured names: `issueLabel` (`toddler`),
`parallelLabel` (`parallel-safe`), `adultLabel` (`adult`) and each `blockedLabels` entry
(`blocked`, `on-hold`). Labels that exist are left as they are, so your colours and
descriptions survive a rerun. On GitHub a label that differs only in letter case is
reported (`Label casing conflict: <name>`) and not created. A label that cannot be looked
up is named (`Could not look up label: <name>`), one that cannot be created
(`Could not create label: <name>`), and `setup` carries on to
`doctor`, which shows what is still missing. Nothing is created with `"issues": "files"`.
With forge issues, `toddler doctor` checks that label exists (the `Issue label` row) and
fails the `Spec children` row when an open spec's open children lack it, naming them
(at most 10, then `(+N more)`): `Spec children: 3 missing toddler: #41, #42, #57`.
A spec child is an open issue whose GitHub parent (sub-issue, any nesting) or GitLab
`Spec: #N` issue is open; children labelled `adultLabel` or a `blockedLabels` label are skipped.

## Many projects and shared limits

Put your projects side by side in one folder, run `toddler init` and `toddler setup`
in each, then start all of them with one command from that folder:

```sh
cd ~/projects    # not itself a repository
toddler run      # starts one independent run per project under it
```

Each project gets its own process, lock and log. Ctrl+C stops them all, and the
command ends with one outcome line per project. Setup writes the machine settings file
`~/.config/toddler/settings.json` (or `$XDG_CONFIG_HOME/toddler`, or `$TODDLER_HOME`) with
the defaults below when it is missing, and never changes an existing one. Every run on
the machine reads these limits, so you change each in that one file:

| Setting               | Default                 | What it protects                                                                            |
| --------------------- | ----------------------- | ------------------------------------------------------------------------------------------- |
| `forgeBudget.rest`    | `4000` requests an hour | Your forge account's REST allowance (GitHub gives 5,000), so the night never locks you out. |
| `forgeBudget.graphql` | `4000` requests an hour | Your forge account's GraphQL allowance, shared by all projects.                             |
| `sessionCap`          | `10` sessions           | The machine's memory: no more agent sessions start at once across all projects.             |
| `diskFloorGb`         | `10` GB free            | The disk: no new stage starts below this, so a full disk never corrupts work.               |

`toddler doctor` and the night summary show the limits in force.

## Run logs and overnight runs

Each `toddler run` appends to its own `.sandcastle/logs/run-<time>.log`, one
synchronous write per line. It starts with the toddler version, PID, providers and
base branch, records every stop (with any signal received and the summary), and ends
with `run ended: <reason>`. On macOS a run keeps the Mac awake with `caffeinate -is -w <toddler pid>`
for as long as it runs. `caffeinate -s` holds only on AC power: a closed lid with no
external display still sleeps. A locked screen does not stop the run.

When the run ends, for any reason, and whenever an issue needs attention, toddler rings
the terminal bell (it writes a bell character to `/dev/tty`). On macOS in Terminal or
iTerm (`TERM_PROGRAM` is `Apple_Terminal` or `iTerm.app`) it also brings the window and
tab running toddler to the front, which needs the Mac to let your terminal control that
app. Other terminals get the bell only. If there is no terminal or the window cannot be
found, the reason goes to the run log and the run carries on. A second Ctrl+C waits at
most half a second for this.

### Timing history

`.sandcastle/logs/timing.jsonl` (ignored by git) gets one JSON line per event, each with
`event`, `issue` and `at` (UTC milliseconds), kept so a time estimate can later be built
from real history:

- `picked`: the issue was first picked in a run.
- `stage-start` / `stage-end`: one stage, with its `role`, `provider` and `model`.
- `wait-start` / `wait-end`: time not spent working, with `kind` `quota` (and the reason)
  or `landing` (and the poll state).
- `landed`: the work landed.
- `opened` / `closed`: for forge issues labelled `adultLabel`, when first seen open and
  when seen gone from the open list (a person's work; not recorded with `"issues": "files"`).

A failure to write is logged and never stops the run.

Ctrl+C (or SIGTERM) and closing the terminal (SIGHUP, logged as `stopped: terminal closed`)
are clean stops: state is saved to resume and the lock is removed. A run meant to outlive
its terminal should run under `nohup toddler run &` or inside tmux. If toddler itself throws
uncaught, the run ends as `crashed: toddler bug` with exit 1, the stack in the log.

## Planning kit

`toddler setup` writes the planning kit (after it, it creates the forge labels), so planning sessions run outside toddler
(by hand, or with the to-spec / to-tickets skills) write specs and issues toddler picks up:

- `.sandcastle/templates/spec.md` and `issue.md` for the configured tracker only
  (files, GitHub or GitLab): where each goes, the frontmatter or `gh` / `glab`
  commands, and the configured `issueLabel`, `parallelLabel`, `blockedLabels` and
  `adultLabel` names written in. Rewritten on every run.
- A short toddler block between `<!-- toddler:start -->` and `<!-- toddler:end -->`
  in `AGENTS.md` and/or `CLAUDE.md`, whichever exist. With neither, `AGENTS.md` gets
  the block and `CLAUDE.md` holds `@AGENTS.md`. Only the text between the markers is
  replaced; a missing or duplicated marker stops `setup` before anything is written.

Files are written only when they change, then committed on the current branch as
`toddler: set up planning kit` (`git commit --only`, so other staged changes stay out).
A kit file you had already edited is written but left for you to commit; on a detached
HEAD nothing is committed.

## Authentication

Where the logins come from depends on the machine's login mode, `TODDLER_LOGIN` (see
[Login modes](#login-modes)). In **host** mode, the default, toddler reads the sign-ins
of the CLIs on the machine, as described below. In **server** mode, for a machine nobody
signs in to, Claude uses a setup token, Codex uses a login toddler keeps in its own home,
and the forge uses a token from the environment (see
[Signing in on a server](#signing-in-on-a-server)). No API keys are needed or used in
either mode.

After the kit, `toddler setup` signs in through the native CLIs the config uses: `gh`
for `forge: github`, `glab` for `forge: gitlab` (host from `glab config get host`, else
gitlab.com), and `codex` / `claude` when listed in `providers` (otherwise
`<provider>: skipped (no role uses it)`). Each step runs the CLI's status check and
only logs in when it fails, printing `<cli>: signed in`, `signing in…` or `not signed in`;
a failed login does not stop `setup`. In server mode it checks the Codex login in
toddler's own home instead of running `codex login`. It then runs `doctor` and exits
with doctor's code. Existing logins are retained.

- **Claude, host mode:** `claude auth login` stores subscription OAuth credentials in
  Claude Code's native Keychain entry on macOS, or in `~/.claude/.credentials.json` on
  Linux. No manually generated `setup-token` is necessary.
  Each sandbox gets the access token through stdin into a file in its private home,
  which the agent's shell reads into `CLAUDE_CODE_OAUTH_TOKEN` and deletes, so the
  token never appears on a command line or in a process listing.
  Usage queries require `user:profile`, obtained through the native login, or a
  separate live usage reader. The runner reads native credentials for model and
  usage calls; it does not invoke any zsh token function. It does not mount your
  Keychain or home directory into the sandbox. `claude auth status` reports an expired
  access token as signed in and does not renew it, so toddler renews an expired login
  on the host with one print-mode request, `Reply with OK.` on `claude-haiku-5-5` with
  no tools, in an empty temporary folder. That spends a few tokens about once every
  eight hours while Claude is in use; a login with time left gets only `claude auth status`.
  A usage read that gets HTTP 401 while the stored access token has expired renews at
  once the same way and reads again; Claude sleeps only if that renewal fails. A login
  sleep names its case: a token that would not renew (toddler retries, no sign-in
  needed), a refused (revoked) login, or a login past its end date; only the last two
  ask for `claude auth login`.
- **Claude, server mode:** a setup token from `claude setup-token`, in
  `CLAUDE_CODE_OAUTH_TOKEN` or in the file `CLAUDE_CODE_OAUTH_TOKEN_FILE` names. It
  reaches each sandbox the same way, through stdin into a private file. toddler never
  stores or renews it. It cannot read the usage endpoint, so Claude's quota comes from
  the stages' own output (see [Quota thresholds and sleeping](#quota-thresholds-and-sleeping)).
- **How long a login lasts:**
  - Host mode, Claude: about 29 days from `claude auth login`. The access token lapses
    every 8 hours and toddler renews it, but renewing never extends the login's end.
    `toddler doctor` and each run log warn when under three days remain, naming the
    date (read from `refreshTokenExpiresAt`; no token value is read out).
  - Server mode, Claude: a setup token lasts one year. `toddler doctor` shows when the
    token file (`CLAUDE_CODE_OAUTH_TOKEN_FILE`) last changed and warns in the month
    before a year has passed; a token in `CLAUDE_CODE_OAUTH_TOKEN` has no date to show.
  - Codex, both modes: no fixed end; it lasts while toddler (or the Codex app in host
    mode) keeps renewing its login.
- **Codex:** `codex login` uses the ChatGPT subscription; `toddler doctor` checks the
  requested models are advertised. The login is `~/.codex/auth.json` (or `CODEX_HOME`)
  in host mode and toddler's own home in server mode. The runner copies only its
  subscription tokens, without the refresh token, into the sandbox's private home, so
  no sandbox ever renews the login; it does not copy host settings, history, or API
  keys. A file-backed ChatGPT login is required; a Keychain-only Codex login is not
  currently supported here.
  On a remote or headless machine, sign in with a device code instead of a browser: in
  server mode run `toddler login codex` (it signs into toddler's own home), and in host
  mode run `codex login --device-auth`. The sandbox setup writes a login only when it is
  non-empty, by rename, and only inside a sandbox home, never your real `~/.codex/auth.json`.
- **GitHub and GitLab, host mode:** the host `gh` (or `glab`) login handles queue
  reads and request creation. Pushes use `origin` and its usual Git credentials
  (currently SSH). The account needs issue read access and branch and request write
  access.
- **GitHub and GitLab, server mode:** a token from the environment, handed to `gh` or
  `glab` in their own environment and to git through a credential helper at the moment
  of a fetch or push (see [Signing in on a server](#signing-in-on-a-server)).
- In both modes forge tokens are never passed to model processes or sandboxes.

Optional host settings go in ignored `.sandcastle/.env`; see `.env.example`.
Never paste tokens into a tracked file or a chat. Logs, state, local environment,
and worktrees are ignored by Git.

## Loops, findings and caps

A **loop** is a repeating cycle of roles that a run keeps going. There are four:

- `implement-review`: the queue described below (implement, review, land).
- `testing`: a finder loop. Its finder stage runs the testing role against the landed
  base and reports **findings**: problems it can show, each with steps, the expected
  quote, the actual result and a failing repro command.
- `security`: a finder loop. The host scans each run without an agent; a session runs
  only for a new alert, a change under `securityPaths` (empty by default), or the weekly
  threat model and red team. Its sessions run the `security` role, with the skills
  `threat-model`, `security-triage`, `fp-check`, `differential-review` and
  `supply-chain-risk-auditor`. Its default models and effort are the same as the
  review role's defaults; `roles.security` changes them.
- `refactoring`: a finder loop. A session runs after every 10 landed issues or 7 days,
  whichever comes first. It starts from the hotspots of the landed base (files that
  change often and by a lot) and reports each finding as one small, reversible
  refactoring step, linking a step to the steps that must land first. Its sessions run
  the `refactoring` role, with the skills `codebase-design`, `to-tickets`, `ponytail`
  and `improve-codebase-architecture`. Its default models and effort are the same as
  the review role's defaults; `roles.refactoring` changes them.

`toddler run` starts the loops in `loops` in the config (default `["implement-review"]`).
`--loop <name>` (or `--loop=<name>`, repeatable) picks loops for that run instead of the
config; an unknown name is refused.

```sh
toddler run                                          # the loops the config enables
toddler run --loop implement-review --loop testing   # these two loops only
toddler run --loop implement-review                  # only implement-review: no finder stage, no new issues
```

Each finding that passes the gate becomes an issue, labelled:

- `toddler`: toddler may build it. The label is `issueLabel` in the config.
- `adult`: a person must do or decide it (`adultLabel`).
- `found-by-<role>`: which finder role wrote it, e.g. `found-by-testing`. It never
  decides who builds the issue.

The labelling rule: a finding marked adult or hands-on is `adult`. Otherwise, if its
quoted expected line is found in the base, it is `toddler`. Otherwise, if it has an
`askBefore` reason or touches a path in `askPaths`, toddler cannot settle it alone: it
files an `adult` decision issue (Question, Options, Recommendation, Decision) and a
`toddler` follow-up blocked on it. Any other finding is `toddler` and its issue has a
"Decision toddler made" section recording the choice. To answer a decision issue, write
your chosen option under `## Decision` and close the issue; the follow-up then unblocks
and builds that option.

Two caps keep a finder from flooding the tracker, each counted per role:

- New-issue cap `issueCap`: a count and a window, `{ "count": 10, "per": "day" }` by
  default. `per` is `day` (local day), `hour` (rolling) or `run`.
- Open-issue limit `openIssueLimit` (default 10): once that many `toddler` issues from
  the role are open, it files no more.

Adult issues use the same two settings as `adultIssueCap` (default 2 per day) and
`adultOpenLimit` (default 3): the adult cap. A finding over a cap is held, not lost, and
is offered again on the next call.

## Queue and roles

1. Add **toddler** (`issueLabel`) to an actionable issue, or write it as a local issue
   file. Ready issues start in issue-number order, one branch per issue.
2. Add **parallel-safe** to an issue only after establishing it can be worked alongside
   others. An issue without it runs only when nothing else runs, and blocks other
   starts while it runs. Add blocking dependencies or **blocked** / **on-hold** to
   defer an issue, or **adult** to keep it for a person. Open blockers count even
   when they are outside the queue.
3. Run `toddler plan` to inspect the next assignments without starting agents.
4. Run `toddler` to implement, review, and land the work.

| Provider    | Implementation      | Review            |
| ----------- | ------------------- | ----------------- |
| Codex       | `gpt-6.1-terra`     | `gpt-6.2-sol`     |
| Claude Code | `claude-sonnet-5-5` | `claude-opus-5-5` |

These are the default model pins (`roles.<role>.models`), invoked as native CLI
sessions. Up to `maxParallelIssues` issues (default 10) are worked at once; when one
finishes, the next ready issue starts at once. Each agent can delegate within its
sandbox; subagents share that provider's quota. A model setting may be a
list of distinct names in preference order (`"claude": ["claude-opus-5-5",
"claude-sonnet-5-5"]`): when a model is sleeping from its quota or a provider usage
limit, its stages move to the next one, and when every model of a provider is
sleeping the provider is sleeping. `toddler plan` shows the order and the model in
use. Claude account access to those pins is verified when
its CLI starts a task.

Every stage, implementation or review, goes to the provider the `ranking` puts first
among those still available. The implementer is sticky: later rounds stay with it
while it is available, and move to another provider for good once it is sleeping.
Implementation and review are always separate sessions.

Each issue branches from the fetched default branch of `remote` (default `origin`),
with its base SHA recorded in local state. That state belongs to one checkout, but
`toddler/*` branches are shared by every worktree of the repository, so a new job can
find its branch left by an earlier run on an older base. Before the implementation stage,
such a branch is rebased onto the recorded base (a fast-forward when it has no commits
of its own); when its commits do not rebase cleanly it starts over from the base, and
the run log names its earlier head. Uncommitted files in a kept worktree are carried
along; when they would be overwritten, the issue needs attention before any agent runs.
Agents commit locally; the host verifies a
clean worktree and runs the project's `verify` command, if set. A passing `verify` and a
structured approving review of the exact resulting SHA are both required before that SHA is pushed to
`toddler/issue-N` (`toddler/local-N` for local issues) and a request is opened.
Forge-issue requests reference the issue for closure on merge. A branch that changed
after review is never published.

After requested changes, implementation and review repeat up to `maxReviewRounds`
(default 10) per issue; past it the issue needs attention (`review-cap`). A failed
stage marks only its issue as needing attention; other issues continue, and the next
run retries it with fresh round counts. Issues that already have a workflow request
are not assigned again.

## Quota thresholds and sleeping

Each subscription is a shared budget: implementation, review, subagents, and other
usage on that account consume it. Four roles do not provide four separate allowances.

The runner checks remaining quota before each stage and every 120 seconds during
model work. By default, at **5% five-hour** or **10% all-models weekly** remaining,
all active sessions for that provider are cancelled. A per-model weekly bucket at
or below **10%** puts only that provider and model to sleep, cancelling only sessions on
that model. Unfinished work remains on disk, and other available models can continue.
A sleep ends when a fresh reading no longer triggers it (for example after a reset). `toddler plan`
prints providers, sleeps and when they wake, slots, the next stages and whether the run would sleep; `toddler plan --json` gives the same data for scripts (per-model sleeps under `unavailableModels`).

The runner exits when no ready issue remains, no agent is working and nothing is
waiting to land. With a role loop enabled (testing, refactoring or security), an
idle run first starts any role session that is due, then waits until every running
role session has ended and each finding it wrote is an issue or dropped, and checks
the backlog again, building any new issues in the same run. It stops with "no
available issues" only when no role has work left; the summary then adds one
"Waited for roles" line with the minutes waited and the issues written, by role. A
run with only the implementation loop stops at once. When every provider is sleeping
it sleeps until the earliest reset
(plus a minute, rechecking at least every 30 minutes) and carries on; an interrupt
ends the sleep. In server mode a run never sleeps on quota: it ends as waiting on
quota (exit code 2 when nothing needs attention), so hosted CI minutes are not spent
waiting, and the next run carries on. Blocked issues, issues with workflow requests, and issues that needed
attention during this run are not scheduled again in it. A missing login or
unreadable quota puts that provider to sleep; invalid review output fails the stage, so its
issue needs attention. Failed verification sends the job back to the implementer with
the verify output; each time counts toward `maxFailedStages`. For an implementation
head, verify runs in its own sandbox at the same time as the review of that head, so it
adds no wait to the review; if verify fails, the review's verdict is discarded and the
job goes back to the implementer with the verify output. Both take a slot under the
machine-wide session cap. The run ends with a summary that lists
every issue needing attention and why, and exits 1 when there are any (every code is in
[Exit codes and the summary](#exit-codes-and-the-summary)).

A provider can refuse a stage at its limit without saying so: Codex has exited with
code 1 after printing only `Reading prompt from stdin...`. Usage readings are otherwise
reused for `quotaReadGapMs` (two minutes by default), so a reading from before the
stage could still allow the provider. When an agent exits with an error and printed no
limit line, toddler reads that provider's usage again unless a reading started after
the stage did. If that reading puts the provider to sleep, the stage is handed back like a
limit: it does not count toward `maxFailedStages`, and the issue waits for the reset.

**Limits:** this is a polling guard, not a provider-enforced spending cap. Server
reporting lag and in-flight calls can consume additional quota before cancellation.
An exact guarantee of leaving quota untouched is not possible. Configure percent-left sleep thresholds in `.sandcastle/config.json` if more headroom is needed:

```json
{ "sleepAt": { "claude": { "weekly": 20 }, "codex": { "fiveHour": 10 } } }
```

Each provider and window is optional; defaults are 5% for five-hour and 10% for weekly. Values must be between 0 and 100; 0 disables that threshold. A missing window does not trigger a sleep. Seatbelt kills normal process groups;
Sandcastle documents a macOS limitation for processes that deliberately detach.

Projects can add synchronous sleep conditions with project-relative module paths:

```json
{ "sleepConditions": [".sandcastle/sleep.ts"] }
```

```ts
// .sandcastle/sleep.ts
export default ({ provider, reading, models }) =>
  provider === "codex" && reading.weekly?.remainingPercent < 30
    ? [{ model: models[0], reason: "Keep weekly quota for other work" }]
    : [];
```

Each default export receives the provider, its valid quota reading, and the distinct models its roles use. Return an array of sleeps: omit `model` to put the provider to sleep, or name a model from `models` to put only that model to sleep. The built-in conditions (a reading with `allowed: false`, then the thresholds) run first, followed by project conditions in config order on every refresh. An `allowed: false` reading puts either provider to sleep, including Claude when a usage override returns it. The first reason for each sleep is kept. Invalid results or errors count as a failed read for that provider and name the module; `toddler doctor` checks that modules load.

Codex usage is read through the documented `account/rateLimits/read` app-server API,
selecting five-hour and weekly windows in the `codex` bucket. Claude's usage
endpoint is undocumented and can change; unknown, stale, or failed quota readings
disable that provider. A setup-token with inference-only scope cannot query it, so in
server mode toddler reads Claude's quota from the `rate_limit_event` lines in each
Claude stage's output instead (also undocumented) and feeds them to the same thresholds
and reset times. Before the first Claude stage on a machine that quota is unknown, and
the stage runs anyway. A stage whose output holds no such line leaves the quota unknown,
Claude carries on without a quota check, and `toddler doctor` warns, naming the Claude
Code version.
In host mode, when the endpoint refuses Claude's own login with HTTP 401 (an expired or revoked access
token), Claude goes to sleep for its login instead. The sleep ends on the quota-read timer once the
host login check passes: `claude auth status` succeeds, the stored access token has not
expired or a host renewal moved its expiry later, and the stored login is no longer the
one the endpoint refused. A revoked login therefore stays sleeping until a renewal or
`claude auth login` stores a new one.

To use another live usage reader, set `CLAUDE_USAGE_COMMAND` or
`CODEX_USAGE_COMMAND` in `.sandcastle/.env` to a trusted host command. Each invocation
must fetch current subscription usage and print only JSON:

```json
{
  "observedAt": 1893452400000,
  "fiveHour": { "remainingPercent": 42, "resetsAt": 1893456000 },
  "weekly": { "remainingPercent": 75, "resetsAt": null },
  "weeklyByModel": {
    "model-label": { "remainingPercent": 60, "resetsAt": null }
  }
}
```

`resetsAt` is Unix **seconds** or null; `observedAt` is the actual measurement time in Unix **milliseconds**, at most 60 seconds old. Use null for an absent five-hour or weekly window and an empty object for no per-model buckets. Percentages must be finite and between 0 and 100. An optional `allowed` (boolean or null, Codex's `ordinaryUsageAllowed`) puts the provider to sleep when `false`; missing means null. The example illustrates the shape, not usable quota data. Never use a static percentage to bypass the stop thresholds. Alternatively,
`CLAUDE_USAGE_TOKEN_COMMAND` can return a profile-scoped OAuth token for the default
Claude usage reader; model calls continue to use the native Claude login.

## Resume and inspect

Press Ctrl-C (or send SIGTERM) to cancel active sessions; each stage stops its agent
and kills any process left running in its worktree before closing. A second Ctrl-C
exits at once. Run the command again to continue unfinished branches. `.sandcastle/state.json` records the stage, base SHA, implementer, review,
PR URL and last error. Dirty worktrees are preserved under `.sandcastle/worktrees/`;
clean worktrees can be removed by Sandcastle while their named branches remain.
Logs are in `.sandcastle/logs/`. Inspect preserved changes before retrying a task.

Only one coordinator may run in this checkout. `.sandcastle/runner.lock` holds the PID and start time; a lock left by a dead run (or a reused PID)
is cleared at the next start and logged, and a previous log with no `run ended:` line is reported.
toddler reads the start time with `ps`. Where `ps` cannot start, as inside any macOS sandbox, toddler reads only
whether the PID runs, so a reused PID keeps the lock until that process ends.
A crash (or a second Ctrl-C) can also leave a stage's processes running;
`lsof +D .sandcastle/worktrees` lists them.
To retry a deliberately closed PR, stop the runner and remove only that issue's job
entry from `state.json`, then inspect its existing branch before restarting: the new job
rebases it onto the current base, or starts it over from the base when it does not rebase cleanly.

## Run on a Linux or cloud server

toddler also runs headless: on a Linux machine (WSL2 included), in a Docker container,
and as a scheduled job in GitHub Actions or GitLab CI. A run on a Mac laptop stays as it
is. toddler still runs inside a checkout of the project; a container or workflow clones
it first. Set the project up once on a laptop (`toddler init`, `toddler setup`, commit
the result); on the server, `toddler doctor` checks the machine and `toddler run` works
the issues.

| Where                | Login mode | Sandbox    | Claude      | Codex                 | State                  |
| -------------------- | ---------- | ---------- | ----------- | --------------------- | ---------------------- |
| Mac laptop           | host       | Seatbelt   | host login  | host login            | on disk                |
| Linux server or VM   | either     | Bubblewrap | either      | either                | on disk                |
| Docker with a volume | server     | Bubblewrap | setup token | `toddler login codex` | on the volume          |
| GitHub Actions       | server     | Bubblewrap | setup token | not run               | rebuilt from the forge |
| GitLab CI            | server     | Bubblewrap | setup token | not run               | rebuilt from the forge |

### The sandbox never falls back

On Linux every agent, `install`, `format` and `verify` runs in Bubblewrap, as it runs in
Seatbelt on macOS. toddler never runs an agent outside a sandbox: there is no
unsandboxed mode and no setting that treats a container as the sandbox. When Bubblewrap
cannot start, `toddler doctor`'s `Sandbox` row fails with the fix, and `toddler run`
refuses to start. Bubblewrap needs unprivileged user namespaces. Ubuntu 24.04 and later
block them until the host runs
`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` (or gives `bwrap` an
AppArmor allowance); a container also needs the flags in [In Docker](#in-docker).

### Login modes

One setting per machine, `TODDLER_LOGIN`, says where provider logins come from: `host`
(the default) or `server`. Set it in the environment, or as `"login"` in the machine
settings file (`settings.json` in `$TODDLER_HOME`, else `$XDG_CONFIG_HOME/toddler`, else
`~/.config/toddler`); the environment wins. Nothing else changes it, not `CI` and not the
project's config, so one project config runs on a laptop and in CI alike. Any other value
is refused at start with a message naming the two.

- **host**: the sign-ins of the CLIs on the machine, as in
  [Authentication](#authentication). toddler stores no login of its own. On a Linux
  server that a person signs in to (`claude auth login`, `codex login --device-auth`,
  `gh auth login`), host mode works as on a Mac.
- **server**: Claude from a setup token, Codex from toddler's own home, and the forge
  from a token in the environment, as described next. The image and both CI templates
  set it.

`toddler doctor`'s first row, `Login`, names the mode and where each provider's login
comes from, never a secret.

### Signing in on a server

- **Claude: a setup token.** On a machine with a browser, run `claude setup-token`
  signed in to the subscription account. It prints a token that lasts one year and can
  only make model calls. Give it to toddler as `CLAUDE_CODE_OAUTH_TOKEN`, or write it
  to a file only its owner can read (`chmod 600`) and set `CLAUDE_CODE_OAUTH_TOKEN_FILE`
  to the file's path. The file wins when both are set, and a file readable by group or
  others is refused. toddler never stores, renews or copies the token anywhere of its
  own. Without one, Claude sleeps for the run with a reason naming both variables, and
  Codex carries on.
- **Codex: only on a long-lived host.** Server mode keeps Codex's login in toddler's own
  home: the `codex` folder in the machine settings folder above (folder `0700`, file
  `0600`), one per machine, shared by every project. Use it only where that folder
  survives between runs: a server, a VM, or a container with a volume there. Sign in
  once with `toddler login codex`, which prints a device code to enter in any browser;
  `toddler logout codex` deletes the login and asks Codex to revoke it. Instead of
  signing in, you can seed the home once from an existing Codex `auth.json`: set
  `CODEX_AUTH_JSON_FILE` to its path, and toddler copies it only while the home holds
  no login. Seed from a login made for this host: once toddler renews it, any other
  copy of that file can no longer renew. With neither, Codex sleeps for the run with a
  reason naming both ways, and Claude carries on.
- **Forge: a token in the environment.** Set `GH_TOKEN` (or `GITHUB_TOKEN`) on GitHub
  and `GITLAB_TOKEN` on GitLab, or the same name with `_FILE` for a file holding it. On
  GitHub use a GitHub App installation token: pull requests opened with a workflow's
  own `GITHUB_TOKEN` start no checks, so landing would wait for checks that never run,
  and toddler refuses a token that acts as `github-actions[bot]`. When GitHub gives no
  answer about the token, the run checks the author of the first pull request it opens
  and stops if it is that bot. On GitLab use a project access token with `api` and
  `write_repository`; a CI job token cannot open merge requests. toddler gives the token
  to `gh` or `glab` in their own environment and to git through a credential helper
  only while git fetches or pushes.
- **Commit identity.** A fresh container has no git identity. Set `TODDLER_GIT_NAME`
  and `TODDLER_GIT_EMAIL`, or `gitName` and `gitEmail` in the machine settings file, or
  `githubApp` (`{ "slug": "<app slug>", "id": <bot user id> }`) there to commit as the
  App's bot. A server-mode run with a forge refuses to start without one.

### In Docker

The [`Dockerfile`](Dockerfile) builds an image with Node, git, Bubblewrap, `gh`,
`glab`, and `claude` and `codex` at pinned versions. It runs as a non-root user with
`TODDLER_LOGIN=server`, and keeps toddler's home in the volume
`/home/toddler/.toddler`. [The image's release workflow](.github/workflows/release-image.yml)
publishes it to GitHub Container Registry as `ghcr.io/OWNER/REPOSITORY:vX.Y.Z` on each
version tag, and as `latest` for the newest one; `OWNER/REPOSITORY` is the lowercased
path of the repository it is published from. Or build it yourself with
`docker build -t toddler .` in a toddler checkout; the example below uses that name, so
put the published image's name in its place to use that instead.

Run it from the project's checkout, mounted at `/work`:

```sh
docker run --rm -it \
  --security-opt seccomp=unconfined \
  --security-opt apparmor=unconfined \
  --security-opt systempaths=unconfined \
  -v "$HOME/.toddler-docker":/home/toddler/.toddler \
  --user "$(stat -c %u:%g .)" \
  -v "$PWD":/work \
  -e CLAUDE_CODE_OAUTH_TOKEN -e GH_TOKEN -e TODDLER_GIT_NAME -e TODDLER_GIT_EMAIL \
  toddler run --for 120
```

The three `--security-opt` flags let Bubblewrap make its user namespace and mount its
own `/proc`; without them `toddler doctor` fails its `Sandbox` row and prints them. On
an Ubuntu 24.04 or later host, also run the `sysctl` above on the host. The volume keeps
toddler's home, and with it a Codex login from `toddler login codex` (run the same
`docker run` with `login codex` in place of `run --for 120`), across container starts.
Each `-e NAME` passes a variable by name, its value read from your shell. The image
holds no secret. [docs/docker.md](docs/docker.md) explains each flag, `--user` and the
volume.

### GitHub Actions and GitLab CI

Copy a template into the project:

- [docs/ci/github-actions.yml](docs/ci/github-actions.yml) to
  `.github/workflows/toddler.yml`. Set up once: the secret `CLAUDE_CODE_OAUTH_TOKEN`; a
  GitHub App installed on the repository, with its id in the variable `TODDLER_APP_ID`
  and its private key in the secret `TODDLER_APP_PRIVATE_KEY`; and `stageTimeoutMinutes`
  below 55 in `.sandcastle/config.json`. It runs on a schedule and by hand, never on
  pull requests, checks out with `persist-credentials: false`, mints an App token,
  allows user namespaces, and runs the image with `run --for 55`, since the App token
  lasts one hour and cannot be renewed.
- [docs/ci/gitlab-ci.yml](docs/ci/gitlab-ci.yml) to `.gitlab-ci.yml`. Set up once, as
  masked CI/CD variables: `CLAUDE_CODE_OAUTH_TOKEN` and `GITLAB_TOKEN`, a project access
  token with `api` and `write_repository`; and `stageTimeoutMinutes` below 170. It runs
  from a pipeline schedule or by hand, in the image, with `run --for 170` under a
  three-hour job timeout. The runner's clone puts the job token in `origin`'s URL, which
  toddler refuses, so the job first resets `origin` to a URL without it. Whether
  gitlab.com's hosted runners let Bubblewrap start is not yet proven; where they do not,
  `toddler run` refuses to start, and a self-hosted runner that passes the three Docker
  flags is the way.

In both, replace `OWNER/REPOSITORY` in the image name and pin a version tag. Both set
`TODDLER_LOGIN=server` and a commit identity, allow one run per project at a time (a
concurrency group, a `resource_group`; toddler's own lock is per disk), and run no
Codex: with no login in toddler's home, Codex sleeps for the run and Claude carries on.
Both keep only the run log and the summary, as an artifact for seven days. Stage
transcripts are never uploaded, because anyone signed in can download a public
repository's artifacts.

### Secrets

- Secrets reach toddler only as environment variables, or as files that a `*_FILE`
  variable names; the one exception is the Codex login toddler keeps in its own home.
  No toddler flag takes a secret.
- A secret reaches a sandbox only through the sandbox setup command's stdin, into a
  private file (`0600`) in the sandbox's home. It is never on a command line or in the
  process listing, a git remote URL or `.git/config`. toddler blanks the token
  variables (`CLAUDE_CODE_OAUTH_TOKEN`, the forge tokens, and each one's `_FILE` name)
  and every key in `.sandcastle/.env` in each sandbox's environment.
- The forge token never reaches a sandbox; on the host, toddler hands it to `gh`,
  `glab` and git itself.
- Pass secrets to Docker by name (`-e NAME`) or with `--env-file` (a `0600` file kept out
  of git), never as `-e NAME=value`, which lands in shell history and the process list.
  In CI, keep them in the platform's secret store (masked variables on GitLab) and pass
  them as environment variables.
- A server-mode `toddler doctor` fails, and `toddler run` refuses to start, while git's
  configuration, included files followed, holds a credential: an HTTP extra header, a
  URL rewrite or a remote URL with a token in it. An agent can read `.git`, so a token
  there would let it push.

### Resuming on a fresh checkout

A runner that starts fresh has no `.sandcastle/state.json` and no local branches. A run
that starts without state rebuilds it from the forge: it adopts each open request from a
`toddler/issue-N` or `toddler/local-N` branch as approved work and carries on landing it,
and deletes a toddler branch on the remote that has no request (a plain delete, never a
force push; with `"landing": "push"` it deletes none). An issue whose stage was cut off
before it opened a request starts again from the beginning. The end-of-run lines say
what it adopted, deleted and restarted.

### Exit codes and the summary

`toddler run --for <minutes>` gives a run a deadline. It starts no stage that could not
end before it (each stage may take `stageTimeoutMinutes`), lets running stages finish,
stops waiting on landing at the deadline, and ends. Keep `stageTimeoutMinutes` below
the `--for` minutes, or the run ends at once.

| Exit code | Meaning                                                                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`       | The run ended with nothing needing attention, for example the backlog is done or the `--for` deadline came.                                    |
| `1`       | An issue needs attention, the run refused to start (a failed check), or toddler crashed.                                                       |
| `2`       | Waiting on quota, with nothing needing attention: a server-mode run, or one at its `--for` deadline, ends instead of sleeping until the reset. |
| `75`      | Another run holds this checkout's lock.                                                                                                        |
| `130`     | Stopped by Ctrl+C or SIGTERM, with nothing needing attention.                                                                                  |

In server mode, or with `--for`, the run also writes a Markdown summary: what landed,
what needs attention and why, and what it waits for. It goes to the file
`$GITHUB_STEP_SUMMARY` names when that is set, else to
`.sandcastle/logs/summary-<time>.md`, and the run prints its path. It holds no token and
no agent output beyond the first line of a failure.

### Limits

- **No unsandboxed mode.** Where Bubblewrap cannot start, toddler does not run.
- **No Codex on hosted CI, and never a Codex seed on a runner that starts fresh.** Never
  give `CODEX_AUTH_JSON_FILE` to a runner that starts fresh: each run would seed again
  from the same file, whose refresh token the first run's renewal already replaced. Only
  GitHub-hosted runners are detected (`RUNNER_ENVIRONMENT=github-hosted`), where toddler
  refuses the seed; GitLab and other short-lived hosts are not guarded automatically.
- **Claude's quota is unknown until the first Claude stage** in server mode; that stage
  runs without a quota check.
- **A job limit ends a run.** A stage the job's own time limit cuts off is lost, and its
  issue starts over on the next run. Set `--for` below the job limit.
- **An agent in a server-mode Claude stage can read the setup token it runs on.** The
  `claude` process holds the token inside the sandbox, and an agent there can reach it.
  The forge token and the other provider's login never enter that sandbox.
- **No documented way to revoke a setup token exists.** A leaked token can stay valid
  until it expires, up to a year after it was made. If one leaks, remove it from every
  secret store that holds it (repository or organisation secrets, CI/CD variables,
  `--env-file` files, token files), then run `claude setup-token` for a new one and
  store that instead.

## Vendored skills

To add a skill or bump a version, edit `vendor/skills.json`. `ref` is a tag, a branch
or a full commit id (for an upstream without tags); `path` is the folder searched for
the skills (default `skills`). Check which other skills it refers to and add those
too. Run `scripts/vendor-skills.sh` (network access is needed for the upstream
repositories), review the diff, and commit it.
Vendored files are copies of upstream files and should not be edited locally.

Toddler also keeps its own skills in `skills/`, one folder each, which `scripts/vendor-skills.sh` does not touch. `vendor/skills/` holds the unedited upstream copies, and `skills/` holds toddler's own. Both load into one name index in `src/infrastructure/utils/skills.ts`, so a skill name must be unique across the two; a duplicate stops the run. Add a toddler skill under `skills/`, and change an upstream skill only by refreshing it from upstream.

## Verification

```sh
npm test
npm run typecheck
npm run smoke:seatbelt
```

`npm run smoke:overnight` (by hand, in a normal macOS terminal, a few minutes) runs the
real CLI with real git and Seatbelt sandboxes against a scripted fake agent installed as
both `claude` and `codex`. Issue-body markers (`do-work`, `forget-commit`, `exit-1`,
`limit-line`, `login-401`) make it misbehave on its first implementation call only; the
first verify hangs. Read-only calls (issue scoring and planning) get an answer with no
estimate or plan, so toddler uses its own. It uses `forge: none` with the files tracker,
a temp `HOME`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME` (never your real logins; the
Keychain is not read when `CLAUDE_CONFIG_DIR` is set), and a bare local origin behind a
`git` wrapper that fails the first fetch and first push (the script exercises that
wrapper itself, and asserts the first attempt fails). Misbehaviour is armed only for the
final run, so the runs the script kills cannot use it up. It checks the exit code,
closed issues, origin's `main`, the run log, no leftover worktrees, `toddler/*` branches
or caffeinate, your uncommitted files untouched, the hung verify killed, and `kill -9`
plus rerun and `kill -HUP`. With `forge: none` toddler itself never fetches or pushes,
so toddler never touches the flaky origin; the script syncs origin through the wrapper
itself.

The seatbelt smoke test uses a disposable repository with no model calls or credentials.
It checks private-home input, host tool access, worktree writes, and denied access
outside the worktree. Tests cover scheduling, review gates, quota cancellation,
fallback, and PR delivery using fake agents. Actual issue implementation still
requires model calls and the project's own verification.

The agent-stop tests and the Claude token tests start real sandboxes (Seatbelt on macOS, Bubblewrap on Linux),
which cannot nest, so they skip inside toddler's own `verify` and run only
when `npm test` runs on the host. Run it by hand after changing how agents are
stopped or swept, or how the Claude token reaches the agent. One Claude token
test runs the installed `claude` against a fake model server on loopback with a
fake token, so it needs no sign-in and spends no allowance. It fails if a
command Claude runs sees `CLAUDE_CODE_OAUTH_TOKEN`, and skips where `claude` is
not installed.

`toddler smoke` explicitly makes four small subscription model calls
in a disposable Seatbelt sandbox, so on macOS only, to check actual authentication and
model access.
Pass `claude` or `codex` to test only one provider. Sandcastle directs Claude's own temporary
files to Seatbelt's private temp directory.

`npm run smoke:proxy` (by hand, in a normal macOS terminal; it uses your Claude and Codex
sign-ins and a few small model calls) runs one real Claude stage and one real Codex stage on a
disposable repository through toddler's host proxy. The repository's committed Parent Controls
block `example.com` and turn localhost and the Keychain service off, so each stage runs in
Seatbelt confined to the proxy's port with DNS denied. With the Keychain service off, a sandbox
gets macOS's root certificates as a file (`SSL_CERT_FILE=/etc/ssl/cert.pem`), since Codex
otherwise reads them through the Keychain service and fails every TLS connection. Before each
stage the smoke renews a login that is about to lapse, as `toddler run` does, so an expired
Claude access token is renewed on the host first. Each agent is asked to fetch
`example.com` and commit a small file. The run passes when both stages commit their file, reach
their model host through the proxy, and are refused `example.com`. It prints a results section
with the hosts each stage asked the proxy for and no login values; `--report <file>` also writes
that section to a file, and `claude` or `codex` runs one provider. The disposable repository is
removed when everything passes, and kept with its stage logs when something fails.

`toddler smoke forge <github|gitlab> <scratch-repository>` checks forge
behaviours toddler relies on but nobody has tried yet. Run it by hand, never in
CI, and only against a scratch repository you own. It refuses to run without
one named, and refuses the repository of the project it is run from (its
`.sandcastle/config.json` `repository` or its `origin` push remote); any other
repository you name is taken to be scratch. It clones the scratch repository
into a temporary directory and opens a request, without auto-merge, from a new
`toddler-smoke-<time>` branch that starts one commit behind the default branch
(which needs at least two commits). Auto-merge is turned on only when the
request cannot merge at once (GitHub `mergeStateStatus` `BLOCKED` or `BEHIND`;
GitLab `detailed_merge_status` other than `mergeable`); otherwise it stops
without merging anything. It then merges the base into the branch, pushes that
merge plainly, delivers again, and polls once. Whatever happens, it then closes
the request and deletes the branch. A check or pipeline that later passes would
let auto-merge merge the smoke commit into the scratch default branch, so the
scratch repository needs a required check that never reports (on GitLab,
"Pipelines must succeed" with a pipeline that never finishes) and, on GitHub,
"require branches to be up to date" and "require linear history" on the
default branch; on GitLab, the fast-forward or semi-linear merge method. Each
line it prints:

- `opened: <url> (…)`: the request and its raw fields before the host push
  (GitHub `mergeStateStatus` and auto-merge on/off; GitLab
  `detailed_merge_status` and `merge_when_pipeline_succeeds`).
- `host merge pushed: <sha> (…)`: the same fields after the plain push of the
  host merge commit.
- `GitHub keeps auto-merge after a host push: yes|no|untested`: whether
  auto-merge survived toddler's own push. `no` means every host merge on GitHub
  ends in "auto-merge was turned off".
- `GitLab source push aborts auto-merge: yes|no`: GitLab documents `yes`;
  toddler re-enables it either way.
- `deliver again: waiting|refused: <reason> (…)`: toddler's real `deliver` on
  the merge commit, which turns auto-merge on again, and the fields after it.
- `GitLab merge commit clears need_rebase: yes|no|untested`: `yes` means a
  host merge is enough on fast-forward and semi-linear projects; `no` means
  such projects end in needs attention; `untested` means the request was not
  `need_rebase` before the push (not a fast-forward or semi-linear project).
- `GitHub linear history on <base>: required|not required|unknown; auto-merge on the host merge commit: accepted|refused`:
  whether a branch requiring linear history accepts auto-merge on a request
  that contains toddler's merge commit.
- `poll: <state>`: what toddler's `poll` makes of the request now.
- `closed: <url>` / `deleted branch: <branch>` (or `could not …`): cleanup; on
  `could not`, close or delete it by hand.

References: [Sandcastle sandbox providers](https://github.com/mattpocock/sandcastle/blob/main/docs/guide/sandbox-providers.md),
[Codex app-server quota API](https://learn.chatgpt.com/docs/app-server),
[Claude model pins](https://code.claude.com/docs/en/model-config),
[Claude status-line usage fields](https://code.claude.com/docs/en/statusline).
