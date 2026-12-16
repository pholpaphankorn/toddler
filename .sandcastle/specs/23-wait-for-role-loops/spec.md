# Wait for role loops

## Problem Statement

toddler runs its loops inside one run per project. When no toddler issue is ready to start, the run stops at once with "no available issues". The role loops in spec 19 and spec 20 (testing, refactoring and security) are meant to write new toddler issues while the run is working. Those roles write their issues a few minutes after they start, and their findings then pass the gate, which takes longer still. A run that stops at the moment the backlog looks empty never sees those issues, so the night ends with work left unbuilt that the roles had already found.

A role that is due but has not started yet has the same problem. The testing role runs when a spec's last issue lands, and the refactoring role after every 10 landed issues. A run that stops right after the last landing never starts that session.

## Solution

When no issue is ready and nothing is running, a run with role loops enabled does not stop while role work is still ahead of it. It starts any role session that is due. It waits until every running role session has ended and every finding it wrote has passed the gate, so each finding is either an issue or dropped. Then it checks the backlog again, and builds any new toddler issues as usual. The run stops with "no available issues" only when no role has work left.

A run with no role loop enabled, or with only the implementation loop, stops at once as it does today.

## User Stories

1. As a person who runs `toddler` overnight, I want the run to wait for the testing, refactoring and security roles when the backlog is empty, so that the issues they write a few minutes later are built in the same run.
2. As a person who lands the last issue of a spec, I want the testing role's session that the landing makes due to start before the run stops, so that the new spec is tested in the same run.
3. As a person reading the night summary, I want to see how long the run waited for role loops and how many issues they wrote, so that a long wait is not mistaken for a stuck run.
4. As a person who runs toddler with only the implementation loop, I want the run to stop at once when no issue is ready, as before, so that a one-loop run does not wait for nothing.
5. As a person whose role finds nothing, I want the run to stop once every role has finished and written nothing, so that the run does not wait forever.
6. As a person who has a finding that fails the gate, I want it dropped before the run decides whether to wait, so that a dropped finding does not keep the run online.

## Implementation Decisions

- **Idle.** A run is idle when no implementation or role session holds a slot, no issue is in landing, and no issue is ready to start. Only an idle run may stop for lack of work.
- **Role work.** Role work is one of three things: a role session that is running, a role session that is due under its cadence (spec 19 for testing, spec 20 for refactoring and security), or a finding from a finished session that has not yet passed the host gate. A finding is no longer role work once it is written as an issue or dropped.
- **Due sessions start at idle.** An idle run starts any due role session before it decides to stop. This keeps spec 19's rule that a finder stage takes a slot only when no toddler issue is ready to start. A role that is not due is not waited for, so a run cannot wait on a role that will never run.
- **Gate counts as busy.** A finder session's findings stay in the run until each is written or dropped. The gate's own limits apply: its sandbox replay has a one-hour command limit, as every sandbox command has.
- **The stop.** An idle run with no role work left stops with "no available issues", as it does today. An idle run with role work left waits for that work to end, then checks the backlog again. The wait ends when the work ends, not on a timer.
- **Bounds.** Every wait has a limit already in place: a finder session ends within its 90-minute limit, a gate step within its sandbox command limit, and the run's `--for` deadline still stops the run as it does today. No new timer is added.
- **Summary.** The night summary gains one line for a run that waited for roles: the minutes waited and the issues the roles wrote, with the roles that wrote them. A run that did not wait prints its summary unchanged.
- **Config.** No new setting. A run waits for role work only when the config enables a role loop, so the wait follows the same switch as the loops themselves.

## Testing Decisions

Tests check external behaviour only: when the run stops, which sessions start, which issues the tracker holds and what the summary prints.

- **Wait for a late finding.** With a fake clock and a fake finder that writes its issue after a set delay, test that the run does not stop before the issue is written, and that the issue is then built.
- **Gate holds the run.** With a fake gate that takes time to decide a finding, test that the run stays online until the finding is written or dropped, and that a dropped finding alone lets the run stop.
- **Due session starts at idle.** With a fake run whose testing cadence is due and whose backlog is empty, test that the testing session starts before the run stops.
- **Stop when no role has work.** With a fake finder that writes nothing, test that the run stops once, with "no available issues", and does not wait again.
- **One loop unchanged.** With only the implementation loop enabled, test that an empty backlog stops the run at once, as the existing workflow tests assert.
- **Summary line.** Test the summary line for a run that waited, and that a run that did not wait prints no such line.
- Prior art: `tests/workflow.test.ts` and `tests/overnight.test.ts` for the run's stop reasons, `tests/scheduler.test.ts` for slots and admission, `tests/runner-fixture.ts` for the fake agent and clock, and `tests/timed-runs.test.ts` for the summary.

## Out of Scope

- Building the role loops themselves. Spec 19 builds the finder stage, the gate and the testing loop, and spec 20 builds the refactoring and security roles.
- Starting a role that is not due, to fill an empty backlog. That would make a run that never ends.
- Changing the finding gate, its caps or its dedupe.
- Running several projects from one parent folder. Spec 21 covers that.

## Further Notes

- The issues in this spec are numbered 330 to 333. They are built after spec 19's loop and finder issues (266 and 267) and its testing cadence (272), since the wait depends on those being in place.
- The wait uses the same role-loop switch that spec 19 adds, so a run with no role loops enabled is unchanged.
- The refactoring and security roles of spec 20 join this wait when their own issues (290 and 291) land. Their cadence is set there.
