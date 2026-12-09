---
title: `refused` means only a real forge rejection
labels: []
blocked_by: [154]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

`attend`'s catch no longer turns "rejected / denied / refused / permission" text into `refused`. `refused` is only a real forge rejection: `! [rejected]`, `remote rejected`, a protected branch, or 403 / `permission denied` on a push or merge. Network errors such as `ECONNREFUSED` are not `refused`. A `gh`/`glab` failure in a landing poll no longer parks the issue; the request is polled again next time.

## Acceptance criteria

- [ ] Runner scenario: a push failing with `ECONNREFUSED` does not park the issue and it lands once the push succeeds
- [ ] Runner scenario: a real `remote rejected` push still needs attention as `refused`
- [ ] Runner scenario: a landing poll that fails twice then succeeds lands the request
