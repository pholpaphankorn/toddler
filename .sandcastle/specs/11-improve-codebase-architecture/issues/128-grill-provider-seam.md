---
title: Grill: a Provider seam with one adapter per provider
labels: [adult]
blocked_by: []
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

For a person with an agent (`/grilling`), not toddler. Settle the shape of a **Provider** seam with two adapters, Claude Code and Codex, so that callers stop branching on the provider's name.

Today `provider === "codex"` branches sit in Stage (auth, setup, the agent), Quotas (usage wire formats, credentials, model matching), agents (environment and the stop signal), limits (the limit line), skills (the skill line) and the CLI (sign-in, version checks). `quota.ts` mixes each provider's reading with the stop-condition engine, which knows nothing about providers.

Questions to settle: what is on the adapter's interface and what stays in Quotas' engine. Whether sign-in from the CLI and [spec 6 Provider logins](../../6-provider-logins/spec.md) (paused) belong behind the same seam. How Stage gets the adapter. Which parsing tests move beside each adapter. Whether `config.ts`'s `Provider` union becomes the adapter registry.

## Acceptance criteria

- [ ] The decisions are written into [the spec](../spec.md) under Implementation Decisions with the date, and Testing Decisions says which tests move to the new interface.
- [ ] The decisions are broken into toddler-ready issues in this spec (from `.sandcastle/templates/issue.md`, with numbers continuing from the highest), and the spec's candidate table links them.
- [ ] Any new domain term is added to `GLOSSARY.md`. If phol rejects the candidate for a reason a future review would need, it is recorded as an ADR in `docs/adr/` and the table says "rejected".
