---
title: A verify that fails after review goes back to the implementer
labels: []
blocked_by: []
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

**Superseded:** verify no longer runs after a review. It runs alongside the review of the implementation head, and a failure there goes back to the implementer without a review verdict; see the review line in the spec's stage failures. The `failedStages` reset rule below still holds.

When the host's verify fails at the end of a review stage, the job goes back to the implementer instead of needing attention. Today a review-stage verify failure is a plain error, so the issue parks at once with `stage-failed`: no retry, no note, and the reviewer's verdict is thrown away. That is what parked #173: verify passed on the implementation head (454 pass, 0 fail), then failed once on the same head after review, and the reviewer's `changes_requested` findings were lost with it.

The reviewer can't change the code, so a verify that fails after review on the head that passed after implementation points to a flaky test or an environment difference, not to the review. The job returns to `implementation` with a note that:

- says verify passed on this same head after implementation and failed after review, so the failing test is likely flaky or load- or environment-dependent;
- asks the implementer to make that test deterministic rather than change the feature to suit it;
- carries the verify output tail, the same as an implementation-stage verify failure.

If the reviewer's report parses, its findings also go to the implementer, the same as `changes_requested`. Either way the job is reviewed again after the implementer's next commit; nothing reaches `approved` on a failed verify. Each bounce counts one stage failure toward `failedStages`, never a review round: a verify failure is not a review finding. For that count to reach its cap, `failedStages` stops resetting when an implementation stage passes. It resets only when a review ends with a verdict (`approved` or `changes_requested`), and, as today, when a later run retries the issue. A review whose verify failed has no verdict, so a test that keeps failing on and off ends in needs attention (`stage-failed`) after `maxFailedStages`, not in an endless loop. Approval resets the count, so merge fix rounds start fresh. The other review-stage outcomes (reviewer commits, unparseable report, reviewed head moved) are unchanged.

## Acceptance criteria

- [ ] Runner scenario: verify passes after implementation, fails after review on the same head; the job goes back to implementation with the "passed after implementation, failed after review" note and the output tail, then is reviewed again and lands
- [ ] Runner scenario: the same with a `changes_requested` report; the implementer gets both the review findings and the verify note
- [ ] The same with an `approved` report: the job is not approved; it goes back to implementation
- [ ] Each such bounce counts one stage failure and no review round; at `maxFailedStages` the issue needs attention (`stage-failed`) with the verify output in its detail
- [ ] A passing implementation stage no longer resets `failedStages`; a review that ends with `approved` or `changes_requested` does
- [ ] Runner scenario: 5 stage failures, a review that ends with a verdict, then 5 more: the issue does not need attention
- [ ] A review stage whose verify passes behaves as today
