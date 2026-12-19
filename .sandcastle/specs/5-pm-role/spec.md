# Planning role

## Problem Statement

`toddler` has implement-review and finder loops, but no role that turns the project's issue queue into a deliberate plan. Findings and human-written issues can compete without a shared priority, parallelism, dependency or time view. A run may also resume with unfinished work that needs judgment, while malformed tracker issues can prevent toddler from selecting work.

## Solution

The planning role is the first role called by the ordinary `toddler` command. Before work loops select issues, it reads the tracker, `toddler plan` estimates and the saved run state; it recommends priority, dependencies and safe parallel work, and normalizes eligible issues into the tracker format. It can continue a prior run when its saved state leaves a judgment unresolved. It works with the implement-review loop before selection, not as another implementation loop.

The role returns proposed issue changes and an ordered plan to toddler's host. The host is the only writer to the configured tracker. The host applies valid-format repairs automatically; changes to priority or dependency are shown for human approval before they affect selection. A planning failure leaves the queue unchanged and allows the run's existing safe behavior to proceed.

## User Stories

1. As a person running `toddler`, I want planning to run first, so that implementation and review start from a considered queue.
2. As a person with issues of different urgency, dependencies and estimated durations, I want the role to prioritize and identify independent work, so that useful work proceeds efficiently.
3. As a person resuming an unfinished run, I want the role to inspect saved state and make a needed continuation judgment, so that work resumes coherently.
4. As a person with a malformed issue, I want the role to repair its toddler format through the host, so that it can be selected safely.
5. As a person whose issue order or dependencies may change, I want to approve those substantive changes, so that the role cannot silently redirect my work.

## Implementation Decisions

- **Start and coordination.** The default `toddler` command invokes planning before loop selection. `toddler run --loop implement-review` also invokes planning, since planning prepares the queue consumed by that loop; a future explicit bypass is outside this spec. The planner is a bounded planning stage, not a persistent loop, and has no issue implementation or review duties.
- **Inputs.** The role receives the current tracker issues and metadata, role findings, prior run state needed for continuation, configuration and the estimates and forecast exposed by spec 18. It uses estimates as scheduling evidence, never as a guarantee or a reason to violate blockers.
- **Plan.** Output is a structured ordered list with issue identity, priority, dependencies, parallel-safety recommendation, estimate reference when available, and a concise rationale. Existing explicit dependencies are respected. The planner may propose dependencies and parallel-safe classification, but cannot claim two issues are safe merely because they have different files.
- **Human gate.** Toddler's host presents substantive priority and dependency changes for approval before they are applied or used to select work. The person may accept or reject the proposed plan. The request for that decision is one `adult` issue per plan, listing its substantive changes apart from format-only repairs. No response means no substantive queue changes; format-only corrections may still be applied. The approved plan is recorded with the run so resumption does not silently regenerate a different order.
- **Tracker writes.** The planning agent has no forge token and no direct tracker write capability. The host owns writes via the configured tracker adapter for files, GitHub and GitLab. It validates the proposal, applies only the approved change set, and preserves unrelated issue fields. Invalid proposals are rejected without partial application.
- **Issue normalization.** The host checks the configured issue schema and required toddler labels before selection. The role can suggest repairs, but the host performs schema-valid, non-substantive formatting and label repairs; missing information that changes task intent is asked for in an `adult` issue, and the malformed issue is blocked by it, rather than guessed. On a forge, a repair returns `applied`; the tracker returns nothing when it writes nothing. The planning gate lifts its hold on an issue only on `applied`.
- **Continuation.** The planner reads prior run state and identifies unfinished or ambiguous work. It may recommend continuation or a hold for human judgment; it does not fabricate completion, reopen a closed issue or discard work.
- **Role configuration and skills.** Planning is a built-in role using the configured planning-role model, effort and skill set conventions established by spec 2 and the role-loop framework. Its skills include issue planning, dependency/parallelism assessment and tracker issue-format validation. Its prompt requires evidence-based rationales and distinguishes estimates from facts.
- **Ordering.** Planning runs once before eligible implementation/finder loop work is selected. Replanning occurs after a new batch of findings or tracker changes is read, and on resume when the recorded plan is absent or stale. It does not continually reorder work while an issue is running.

## Testing Decisions

Tests assert observable plans, tracker writes and run selection using realistic issue fixtures. Verify that planning precedes selection; estimates from `toddler plan --json` appear as references; explicit blockers prevent parallel selection; independent issues can be marked parallel-safe; substantive changes remain unapplied until approved; rejection leaves priority and dependencies unchanged; format-only repairs are host-written without changing task meaning; malformed or partial proposals cause no partial writes; and resumed runs retain the approved plan unless inputs changed. Exercise files, GitHub and GitLab tracker adapters with their existing fake-host conventions. Test that the planner receives no forge credentials and cannot write directly.

## Out of Scope

- Implementing issues, reviewing code or creating findings; those remain other roles' duties.
- Time estimation and simulation, specified in [Time estimates](../18-time-estimates/spec.md).
- The testing, refactoring and security finder roles' own discovery methods and caps.
- Multi-project orchestration and shared cross-project resources.
- A separate planner CLI or a manual-only planning workflow.
- Automatic closure, reopening or semantic rewriting of issues.

## Further Notes

- This replaces the paused PM-role map. Its temporary-patch notes and assumptions about unsettled tracker/role infrastructure no longer describe the intended architecture.
- Implementation depends on [Role loops](../19-role-loops/spec.md). The issues below use `blocked_by` to name the specific role-loop issues they require.
- Issue numbers 280–289 are reserved for this spec.
