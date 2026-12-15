---
title: Write a finding as a labelled GitHub or GitLab issue with a fingerprint marker
labels: [toddler]
blocked_by: [260]
parent: 19
status: open
---

## Parent

[Role loops](../spec.md)

## What to build

On GitHub and GitLab, the tracker learns to create an issue. A finding becomes an issue labelled `toddler` and `found-by-<role>`, with a hidden marker in its body that holds the finding's fingerprint, so a later dedupe can read it back. The host makes the write with the project's own forge access. No forge token enters a sandbox. The labels already exist once setup has run.

## Acceptance criteria

- [ ] A finding written to a fake GitHub response creates one issue with the `toddler` and `found-by-<role>` labels.
- [ ] The issue body ends with a hidden marker that holds the finding's fingerprint.
- [ ] The same finding written to a fake GitLab response creates the same labels and marker.
- [ ] The write uses the host's forge access, and the sandbox receives no token.
- [ ] A failed write is reported as a failed write and files nothing new on retry.
