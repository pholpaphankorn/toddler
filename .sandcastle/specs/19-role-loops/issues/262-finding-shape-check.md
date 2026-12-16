---
title: Reject a finding block that is missing required fields
labels: [toddler, parallel-safe]
blocked_by: [229]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

A finder session ends with one findings block. Before any other gate step, the host checks its shape: every required field is present and non-empty, the fingerprint has its four parts, the evidence holds no more than 40 lines, and a security finding carries its private flag. The expected behaviour names a path and a quoted line. A decision the finding needs carries a question, two or more options and a recommendation, and its askBefore class is one of the named classes or none. A block that fails is dropped and counted in the run's state. It is never written and never shown as an issue.

## Acceptance criteria

- [ ] A block with every required field passes the shape check.
- [ ] A decision with fewer than two options, or with no recommendation, is dropped and counted.
- [ ] A block naming an askBefore class that spec 19 does not define is dropped and counted.
- [ ] A block missing any one required field is dropped, and the run's state counts it.
- [ ] A fingerprint without its role, its rule or charter, its file or its symbol is dropped.
- [ ] Evidence longer than 40 lines is dropped.
- [ ] The tests feed real finding blocks through the check and read the result back.
