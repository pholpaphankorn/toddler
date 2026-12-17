---
title: Run real Claude and Codex stages through the proxy with phol's consent
labels: [adult]
blocked_by: [244, 245]
parent: 17
status: open
---

## Parent

[Parent Controls](../spec.md)

## What to build

Run one real Claude stage and one real Codex stage with the proxy, the Keychain and localhost rules on, against a disposable repository. Each stage must reach its model host and fail to reach a blocked site. This uses phol's sign-ins and model calls, so a person starts it: toddler never picks this issue up. The result is recorded in the issue.

## How to run

In a normal macOS terminal, in a checkout of main with `npm ci` done, run `npm run smoke:proxy -- --report <file>`. It prints the results section to record here, and writes it to the file.

## Acceptance criteria

- [ ] A real Claude stage completes a small change in the disposable repository through the proxy.
- [ ] A real Codex stage completes a small change in the disposable repository through the proxy.
- [ ] Each stage is refused a site on the block list, and its model host is reached.
- [ ] The results, with no secret values, are recorded in this issue.
