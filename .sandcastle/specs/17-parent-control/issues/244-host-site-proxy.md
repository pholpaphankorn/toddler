---
title: Run a host proxy that blocks and allows websites for agents
labels: [toddler]
blocked_by: [242]
parent: 17
status: closed
---

## Parent

[Parent Controls](../spec.md)

## What to build

When the rules block or allow websites, toddler runs a CONNECT proxy on the host with the block and allow lists. Each sandbox stage's `HTTPS_PROXY` points at it, the sandbox may connect only to the proxy's localhost port, and DNS is denied. Node's fetch is set to use the proxy with `NODE_USE_ENV_PROXY=1` for every stage. The model hosts for each provider are always allowed: `api.anthropic.com` and `platform.claude.com` for Claude, `chatgpt.com` and `auth.openai.com` for Codex. The proxy sees host names only and does not decrypt traffic. It is stopped when the run ends.

## Acceptance criteria

- [ ] With the internet on and a host on the block list, a stage's request to that host is refused and a request to any other host succeeds.
- [ ] With the internet off, a host off the allow list is refused and a host on it is reached.
- [ ] The model host for the stage's provider is reached in both modes.
- [ ] A direct connection that skips the proxy fails, and so does a DNS lookup.
- [ ] The proxy is stopped when the run ends, and no proxy process is left after it.
- [ ] A test uses a real local proxy and a disposable repository, with no real credentials and no model calls.
