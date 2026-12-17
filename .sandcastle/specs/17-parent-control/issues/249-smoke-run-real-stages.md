---
title: Run real Claude and Codex stages through the proxy with phol's consent
labels: [adult]
blocked_by: [244, 245]
parent: 17
status: closed
---

## Parent

[Parent Controls](../spec.md)

## What to build

Run one real Claude stage and one real Codex stage with the proxy, the Keychain and localhost rules on, against a disposable repository. Each stage must reach its model host and fail to reach a blocked site. This uses phol's sign-ins and model calls, so a person starts it: toddler never picks this issue up. The result is recorded in the issue.

## How to run

In a normal macOS terminal, in a checkout of main with `npm ci` done, run `npm run smoke:proxy -- --report <file>`. It prints the results section to record here, and writes it to the file.

## Acceptance criteria

- [x] A real Claude stage completes a small change in the disposable repository through the proxy.
- [x] A real Codex stage completes a small change in the disposable repository through the proxy.
- [x] Each stage is refused a site on the block list, and its model host is reached.
- [x] The results, with no secret values, are recorded in this issue.

## Results

phol ran the smoke on a Mac with real sign-ins, and both stages passed. In the rules line below, `localhost off` and `Keychain off` mean both rules were in force: the sandbox was denied the Keychain service and every localhost port but the proxy's.

An earlier run the same day failed both stages on two toddler bugs, which pull request #236 fixed. The smoke did not renew Claude's lapsed access token before its stage, as `toddler run` does. With the Keychain service denied, Codex could not load the system's root certificates, so every TLS connection it made failed.

### Live run, 2026-12-17

Ran `npm run smoke:proxy` on macOS 27.2.1 with Node 26.15.0; Claude 2.1.336 (Claude Code); Codex codex-cli 0.174.0.
Rules, read from the disposable repository's committed config: internet on; blocked example.com; localhost off; Keychain off. Each stage ran in Seatbelt confined to the proxy's port, with DNS denied.

| Stage | Model | Change committed | Model host reached | example.com refused |
| --- | --- | --- | --- | --- |
| Claude | claude-sonnet-5-5 | yes | yes: api.anthropic.com | yes: curl printed `curl: (56) CONNECT tunnel failed, response 403 000` |
| Codex | gpt-6.1-terra | yes | yes: chatgpt.com | yes: curl printed `curl: (56) CONNECT tunnel failed, response 403 000` |

What each stage asked the proxy for:

- Claude: api.anthropic.com:443 connected ×3, example.com:443 refused ×1
- Codex: chatgpt.com:443 connected ×14, sdmntprsouthcentralus.oaiusercontent.com:443 connected ×1, sdmntprcentralus.oaiusercontent.com:443 connected ×1, sdmntprwestus3.oaiusercontent.com:443 connected ×1, sdmntpreastus3.oaiusercontent.com:443 connected ×1, sdmntprwestus.oaiusercontent.com:443 connected ×1, example.com:443 refused ×1, ab.chatgpt.com:443 connected ×1

Result: passed, 2 of 2 stages.
