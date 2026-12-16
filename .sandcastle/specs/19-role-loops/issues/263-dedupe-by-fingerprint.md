---
title: Dedupe findings by their fingerprint against open and recently closed issues
labels: [toddler]
blocked_by: [261, 262]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

Before a finding is written, the host checks its fingerprint key, which is the role, the rule or charter, the file and the symbol, and never a line number. It reads the open issues and the issues closed in the last 90 days from the tracker. An open match means the finding is skipped. A closed match within 90 days means the finding is filed as a regression that links the old issue. An issue closed as won't fix keeps its key suppressed. A finding whose title is near an open title in the same role is recorded in the run's state and not filed. The dedupe runs before the labelling rule and reads both `toddler` and `adult` open issues.

## Acceptance criteria

- [ ] A finding whose key matches an open issue is skipped and writes nothing.
- [ ] A finding whose key matches an open `adult` issue is skipped.
- [ ] A finding whose key matches an issue closed within 90 days is filed as a regression that links the old issue.
- [ ] A finding whose key matches an issue closed more than 90 days ago is filed as a new issue.
- [ ] A finding whose key matches an issue closed as won't fix is skipped.
- [ ] Moving code to another line does not make a new finding.
- [ ] Tests run against a fixture of open, closed and won't-fix issues and read the outcome back.
