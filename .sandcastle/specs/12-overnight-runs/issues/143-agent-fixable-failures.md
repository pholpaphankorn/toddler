---
title: Which stage failures go back to the agent in the same run
labels: [wayfinder:grilling, adult]
blocked_by: [141]
parent: 12
status: closed
assignee: phol
---
## Question

Using the failure audit, decide which stage failures stop parking the issue and are handled inside the run instead, and how. In particular:

- **Uncommitted files after implementation**: toddler commits what the agent left (as it already commits the formatter's output), the implementer gets another round with a note, or the reviewer is told. Which one, and what keeps junk or secrets out of a host commit.
- The other after-stage checks (no commits, branch moved, formatter or verify failing, an unparseable review report, sandbox install or setup failing, idle timeout): retry, send back to the agent with the failure, or needs attention.
- How many in-run retries before it really needs phol, and whether they count as review rounds.
- What **Needs attention** is left holding, so the glossary entry stays true.
- The scenario tests (A) each answer adds to [How the overnight tests are built](146-overnight-tests.md).

## Answer

Grilled with phol, 2026-12-07. No stage failure that an agent or a plain retry can get past parks the issue anymore. Toddler sends it back inside the run, and the issue needs attention only after **6 stage failures in a row**.

| Failure | What the run does |
|---|---|
| Uncommitted files after implementation | Another implementation stage in the same worktree (sandcastle reuses the branch's worktree). Its note lists the uncommitted paths and tells the agent to commit or delete them. Toddler never commits files the agent left, so junk and secrets stay out of host commits. |
| Uncommitted files after review | Toddler discards them (`git reset --hard` + `git clean -fd` to the reviewed head) and uses the verdict as normal. |
| No commits, formatter failed, verify failed | Another implementation stage. The failure goes in as feedback: the formatter or verify output tail, or "no commits were produced". It takes the same path as review findings. |
| Reviewer moved commits | Toddler resets the branch to the reviewed head. The review runs again with the note "do not commit; report findings only". |
| Review report can't be parsed | The review runs again. Its note repeats the required format and quotes the parse error. |
| Agent switched branches | Toddler checks the assigned branch back out and re-runs the same stage with a note. If the worktree's git is too broken for that, it is host git, decided in [144](144-transient-outside-failures.md). |
| A merge fix check fails | Another merge fix implementation round, with the failed check as the note. |
| Sandbox install or setup fails, 600 s idle timeout, agent exits with an error that isn't a limit | The same stage runs again as it was, with no note. The scheduler may pick the other provider. A login failure is decided in [145](145-login-expiry-mid-run.md). |

**Budget.** There is a separate count on the job, `failedStages`, with config `maxFailedStages`, default **6**. Every failure kind above adds to it, flaky ones included, and it counts across both roles. Any stage that passes resets it to 0, and so does a later run that retries the issue (as `review-cap` resets `reviewRounds`). It never touches `reviewRounds`. When it reaches the cap, the issue needs attention as `stage-failed`, with the last failure as its detail.

**What Needs attention holds now.** `review-cap`, `merge-fix-cap`, a required human review, `refused` (what counts as refused is decided in [144](144-transient-outside-failures.md)), and `stage-failed` only after the cap above. The glossary entry is updated to match.

**Scenario tests (A) for [146](146-overnight-tests.md).**
- One table-driven scenario with a row per failure kind above. The fake stage runner fails once in that way, then succeeds. Each row asserts that the issue lands in the same run, that the next stage's prompt carries the note (where there is one), and that `reviewRounds` is unchanged.
- 6 failures in a row: that issue needs attention as `stage-failed`, and the run still lands another issue.
- 5 failures, a pass, then 5 more: the issue still lands.
- Which file and fixture hold these stays with 146.
