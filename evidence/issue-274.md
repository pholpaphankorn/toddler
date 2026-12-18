# Issue 274: real app live run on a seeded failing test

## Result

Passed on the four acceptance points that a person must see: one testing issue
for the seeded failure, the implement-review loop picking it up in the same run,
logs and the issue kept, and a second run that files no duplicate.

- Run 1: the host's live test failed on the seeded test and filed one issue,
  `Live test failed`, labelled `toddler` and `found-by-testing`. The implement-review
  loop picked it up in the same run: five implementation attempts (claude and codex),
  each with no commit, so the issue ended `needs attention` (`stage-failed`).
- Run 2 (same repository, next day simulated): the finder ran and reported no
  findings of its own; no second issue was filed. The issue count stayed at one.

## How it was run

- A scratch repository with one passing test and one seeded failing test
  (`node --test` on `2 + 2 === 5`). `verify` runs the passing test; `liveTest`
  runs the seeded one. Loops: `implement-review` and `testing`.
- Real git, real Seatbelt sandboxes, toddler run from a scratch HOME with scratch
  login files. The agents were a fake `claude` and `codex` with no model calls.
- The fake implementer gives up on the seeded issue, so the issue stays open for
  run 2. This is the test's design, not a product choice.
- The first attempt misrouted the fake finder session, so its logs are kept as
  evidence but not counted. Run 1 was then repeated on a clean repository.
- Run 2 cleared `lastBaselineSession` in the scratch state, so the testing
  finder was due on the same calendar day. Without it the cadence skips the finder
  and dedupe is never reached.

## Gaps

- Run logs do not print the live test's own result. The dedupe skip is shown by
  the finder running with no new issue filed, not by a logged live-test line.
- The implementer never fixed the seeded test, so the landing path was not run.

## Versions

- toddler commit: 73ee0580ee2d2e9360c12e76b0a674944a324da5
- Node v26.15.0, git 2.53.0 (macOS)

Evidence files (outside the repository): run 1 logs and issue, run 2 stdout and
notes under the crewmate's evidence folder, `run-1-logs/`, `run-2-stdout.txt`,
`run-2-note.txt`, and `attempt-0-fake-misrouted-finder/`.
