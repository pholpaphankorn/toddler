---
title: Write a finding as a labelled GitHub or GitLab issue with a fingerprint marker
labels: [toddler]
blocked_by: [260]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

On GitHub and GitLab, the tracker learns to create an issue. A finding becomes an issue labelled `toddler` or `adult`, as the labelling rule in spec 19 gives it, and `found-by-<role>`, with a hidden marker in its body that holds the finding's fingerprint, so a later dedupe can read it back. The host makes the write with the project's own forge access. No forge token enters a sandbox. No file in the repository is edited. The labels already exist once setup has run, `adult` included (spec 14).

## Acceptance criteria

- [ ] A finding written to a fake GitHub response creates one issue with the label the rule gives it (`toddler` or `adult`) and `found-by-<role>`.
- [ ] Writing a forge issue changes no file in the repository.
- [ ] The issue body ends with a hidden marker that holds the finding's fingerprint.
- [ ] The same finding written to a fake GitLab response creates the same labels and marker.
- [ ] The write uses the host's forge access, and the sandbox receives no token.
- [ ] A failed write is reported as a failed write and files nothing new on retry.
