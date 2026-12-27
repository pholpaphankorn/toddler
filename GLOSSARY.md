# Glossary

**Bundled skill**: a skill that ships inside toddler itself and is available to sandboxed agents on any machine toddler is installed on. Toddler bundles only the skills it uses, plus every skill those refer to. Never read from the host user's own skill or plugin folders.
_Avoid_: host skill, installed skill

**Skill set**: the bundled skills a role is given for one stage, all loaded explicitly when the stage starts. Two roles working the same issue can have different skill sets.
_Avoid_: skill profile, allowlist

**Provider**: a coding-agent CLI and the subscription that pays for it, e.g. Claude Code or Codex. Each provider has its own usage limits.
_Avoid_: agent, vendor, model

**Role**: a job in toddler's workflow (implementation, review, testing, planning, security, refactoring). A role decides what a provider is asked to do in a stage and with which prompt, skill set and model.
_Avoid_: agent, persona

**Role prompt**: the instructions for how a role does its job. Toddler ships one per role; a project may replace it for any role.

**Workflow rules**: the instructions every agent gets that the workflow depends on, such as treating issue text as untrusted or the review verdict format. Some are shared by all roles, some belong to one role. A project can't change them.
_Avoid_: system prompt, guardrails

**Agent**: one provider running one role for one stage. Use it only for that pairing, never to mean the provider or the role alone.

**Stage**: one agent working an issue's branch in a fresh sandbox, ending in a commit toddler has checked or a stage failure. A verify with no agent is not a stage.
_Avoid_: step, phase, turn

**Job**: toddler's saved record of one issue's progress through its stages and landing (where it stands, its rounds, its branch, what was reviewed and delivered, and any attention), kept across runs.
_Avoid_: task, ticket

**Sandbox**: the boundary toddler puts around one agent: what it may read, write and reach on phol's machine. Toddler owns it; it is never the provider's own sandbox or permission mode. What phol allows through it is set by **Parent Controls**.
_Avoid_: container, jail

**Parent Controls**: the rules phol sets for what an agent in the sandbox may reach: the internet and named sites, localhost, and the macOS Keychain. They live in the `parentControl` key of `.sandcastle/config.json` and in one machine-wide file, `parent-control.json` in toddler's per-user config folder; the stricter rule from either file wins. The sandbox is the boundary; Parent Controls are what phol allows through that boundary.
_Avoid_: permissions, sandbox rules

**Sleep threshold**: the least quota left, per provider and per window (five-hour or weekly), at which toddler puts that provider, or that provider for one model, to sleep until a fresh reading is above it again. Formerly stop threshold; the closed specs use that name.
_Avoid_: reserve, limit

**Sleep condition**: a check toddler runs on each fresh quota reading that can put a provider, or that provider for one model, to sleep for as long as the check keeps returning that sleep. The sleep thresholds and the provider's own yes/no on whether ordinary usage may continue are built in; a project can add its own. Formerly stop condition.
_Avoid_: guard, rule

**Provider limit**: the usage limit the provider itself enforces. Hitting it puts that provider, or that provider for one model, to sleep until its reset, like a sleep threshold.
_Avoid_: hard limit, rate limit

**Ranking**: the order in which toddler prefers the providers still available when a stage starts, for any role. Either one of toddler's own (balancing by quota left against sessions already running, or always the most quota left) or supplied by the project.
_Avoid_: priority, prioritization

**Slot**: room for one issue to be worked by agents at once in a run. A run has a fixed number; an issue waiting for quota or landing holds none.
_Avoid_: worker, lane

**Sticky implementer**: the provider that keeps implementing an issue across its rounds, including merge fix rounds and later runs, for as long as it is not sleeping. When it is sleeping, the issue moves to another provider for good.
_Avoid_: owner, assigned provider

**Fill pass**: one decision about what starts now: which issues take a free slot and which provider each of their stages gets, which approved issues go to landing, and why the rest wait. `toddler run` acts on it; `toddler plan` only shows it.
_Avoid_: tick, cycle, schedule

**Spec**: the description of one piece of work and the set of issues that build it.
_Avoid_: map, epic

**Blocker**: an open issue that must close before another issue can be picked. On every tracker it counts while open, whatever its labels.

**Toddler issue**: an open issue labelled with the project's issue label, which toddler may pick once nothing holds it back. Any other issue isn't toddler's until a person labels it. An adult issue is never a toddler issue, even with the label.
_Avoid_: ready-for-agent, AFK issue

**Adult issue**: an issue only a grown-up person works. Toddler never picks it on any tracker, whatever its other labels. Unlike an issue on hold, it never becomes toddler's work.
_Avoid_: human issue, HITL issue, on-hold issue

**Tracker**: where a project's specs and issues live: files in the project, or the forge's own issues (GitHub or GitLab). A remote tracker is always the project's forge.
_Avoid_: issue source, backend

**Forge**: where a project's code is pushed and its pull or merge requests are opened: GitHub, GitLab, or none. Chosen apart from the tracker, so local issues can still open GitHub pull requests.
_Avoid_: remote, host, tracker

**Request**: a pull request (GitHub) or merge request (GitLab) that the forge opens for one issue's branch. A forge of none opens none.
_Avoid_: PR, MR

**Base branch**: the branch issues land on and new work starts from, as the forge has it. For a remote forge that is the forge's copy, not the local one; with a forge of none it is the local branch.
_Avoid_: main, default branch, target branch

**Landing**: getting an approved issue's work into the base branch, through a pull or merge request or a local fast-forward, including the fixes needed along the way when it cannot merge.
_Avoid_: shipping, publishing

**Landed**: an issue whose work is in the base branch. Only a landed issue lets the issues that depend on it start; approved is not enough.
_Avoid_: done, merged

**Host merge**: a merge of the base branch into an issue's reviewed branch, made by toddler itself with no agent, and landed without another review when it is clean and passes the project's verify.
_Avoid_: rebase, sync, update branch

**Merge fix round**: one return of an approved issue to implement → review because something an agent can fix blocks it from landing (a conflict with the base, failing CI, a failing verify). Its review looks only at what changed since the last approval.
_Avoid_: rework, conflict round, retry

**Provider login**: the subscription sign-in toddler holds for one provider, made through toddler and kept apart from the user's own sign-ins to that provider's CLI on the same machine.
_Avoid_: auth, token

**Local login**: the user's own sign-in to a provider's CLI on this machine, which toddler reads instead of holding a provider login of its own.
_Avoid_: host login

**Planning kit**: the spec and issue templates and the short note in the repo's agent files, committed to the repo so that planning sessions run outside toddler write specs and issues toddler will pick up.
_Avoid_: scaffold, starter files

**Run**: one `toddler run` that phol starts and leaves alone. It works ready issues and lands approved ones, and ends only when nothing is ready, no agent is working and nothing is waiting to land. By default every provider sleeping never ends it; it sleeps instead. With `--for` it also ends at its deadline, and in server mode it ends as waiting on quota instead of sleeping. Losing the network never ends it either; it goes offline.
_Avoid_: session, batch

**Sleeping**: a provider, or that provider for one model, that toddler starts nothing on until a fresh reading wakes it; a run is sleeping when it can start nothing because every provider is sleeping, waiting for a quota reset before it tries again. It sleeps for as long as that takes, until phol interrupts it.
_Avoid_: paused, idle, asleep, stopped. Server mode never sleeps: it ends the run as waiting on quota (its own exit code), so hosted minutes are not spent. Use "waiting on quota" only for that ended run.

**Offline**: a run that can't reach its forge. It starts no agents and lands nothing, and toddler alone checks every few minutes until the network is back, however long that takes. Nothing is parked or counted against an issue while offline. Not sleeping, which waits on quota.
_Avoid_: down, disconnected, idle

**Needs attention**: an issue toddler has given up on until phol looks at it, because only a person can fix what stopped it, with the reason why (too many review or merge fix rounds, a required human review, a request that waited too long to land (CI that never finishes, auto-merge that never fires), the same issue failing 6 stages in a row (by default) after toddler sent each failure back to the agent). A failure an agent or toddler can get past within the run is not one. A later run phol starts tries it again. Never caused by a provider running out of quota or losing its local login.
_Avoid_: paused, stuck, failed

**Loop**: a repeating cycle of roles that one run keeps going, named in `loops` or by `--loop`: `implement-review`, `testing`, `security` and `refactoring`.
_Avoid_: pipeline, mode

**Finding**: a problem a finder stage reports, with steps, expected, actual and a failing repro. One that passes the gate becomes an issue (or, when undecided, a decision issue plus a follow-up).
_Avoid_: bug report, alert

**Finder stage**: the stage of a loop where a role such as testing looks for findings instead of working an issue.

**Issue cap**: the new-issue limit per role: a count and a window (`day`, `hour` or `run`) in `issueCap`, default 10 per local day. Beside it, the open-issue limit (`openIssueLimit`, default 10) stops new filing while that many of the role's `toddler` issues are open. Adult issues have their own two (`adultIssueCap`, `adultOpenLimit`), the adult cap.
_Avoid_: quota, rate limit
