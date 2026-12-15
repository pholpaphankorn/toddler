---
title: Provider logins
labels: [wayfinder:map, adult]
status: open
---
<!-- Wayfinder map. Tickets are files in issues/ with `parent: 6`. All carry `adult` so `toddler` never tries to implement them. -->

## Destination

A spec for how toddler gets, stores, renews, hands to sandboxes, and revokes its own **provider logins** for Claude Code and Codex: usable beside the host's `claude`/`codex` sign-ins (host mode) or instead of them (server mode), usable headless (no browser, no macOS Keychain required), no manual re-login in normal use, and no credential lost or expired mid-run. Ready to break into toddler issues.

## Notes

- **Resumed 2026-12-15** by the headless-toddler plan of 2026-12-15. The decisions below under "Decisions from the headless plan" are settled; tickets 32 to 35 are answered from it and issues 311 to 315 carry the build. Running on a Linux server is now a requirement, specified in [spec 22](../22-run-on-a-linux-server/spec.md); it supersedes the "running toddler off macOS is not a deliverable", "Host CLI logins are never read" and "No migration" lines below: host logins stay, beside the server login.
- **Paused 2026-11-13** (current auth still works). On resume, re-read the current code ([quota.ts](../../../src/quota.ts), [runner.ts](../../../src/runner.ts), [main.ts](../../../src/main.ts), [agents.ts](../../../src/agents.ts), the former bash setup wizard (deleted in spec 10)) before working any ticket: it is expected to change a lot, so the code facts below and in the tickets may be stale. Re-check them and update the map and open tickets first.
- **Changed 2026-12-04** by [spec 11's Provider seam](../11-improve-codebase-architecture/spec.md): each provider gets an adapter that reads its local login. A toddler-held provider login would land behind that adapter's login method, not in Stage or Quotas.
- Domain: toddler on `@ai-hero/sandcastle` 0.14.0. Today [quota.ts](../../../src/quota.ts) `claudeToken` reads the **access token** from Claude Code's Keychain entry (or `.credentials.json`) and never refreshed it (*stale: since commit d7a4084 an expired host login is renewed during a run*); it is used for the usage endpoint and passed to Claude sandboxes as `CLAUDE_CODE_OAUTH_TOKEN` (*stale: since PR #105 through the setup command's stdin into a private file*; [runner.ts](../../../src/runner.ts)). `codexAuth` copies `~/.codex/auth.json` tokens (incl. refresh token) into each sandbox's private home. `toddler setup` (then a bash wizard; TypeScript in `main.ts` since spec 10) runs the host `claude auth login` / `codex login`.
- Symptoms that started this: (1) Claude quota reads fail from the second issue of a run; (2) `claude auth login` needed daily; (3) Codex depends on host files, blocking a future remote server.
- **Changed 2026-11-25** by [doctor, setup, init, plan and smoke](../7-harness-boundary/issues/72-cli-modes.md): toddler keeps **local logins** (host CLI sign-ins, set up by `toddler setup`); the standalone provider login comes **alongside** them, not as a replacement. The settled notes "Host CLI logins are never read" and "No migration … replaces the host-reading path" below no longer hold; on resume, decide how a project picks between the two.
- Settled while charting (user's calls):
  - One provider login per provider **per machine**, shared across projects. *Superseded 2026-12-15:* in host mode the login is the host CLI's own and toddler stores nothing; only the server-mode Codex login is toddler-owned. Host CLI logins are read in host mode.
  - Headless use is a design constraint; running toddler off macOS is not a deliverable.
  - Security comes from least privilege, private storage, short-lived credentials in sandboxes, and easy revocation, not forced daily logins. Goal: no manual re-login in normal use.
  - A sandbox gets the shortest-lived credential that works (access token, never the refresh token) unless research shows a provider CLI cannot run without it.
  - Mid-run login failure: renew once; if that fails, stop that provider for the run (as today). No pause-for-login.
  - `toddler logout` is in scope for what toddler stores. *Narrowed 2026-12-15:* only `toddler logout codex` (server mode) is built; toddler stores no Claude login.
  - No migration. *Superseded 2026-12-15:* the host-reading path stays as host mode.
  - The concern-1 bug is diagnosed here and fixed by this spec (a trivial fix may be pulled out).
- Tracker: these files, same conventions as [spec 4](../4-quota-aware-scheduling/spec.md). Claim = `assignee:` frontmatter; resolve = `## Answer` + `status: closed`; blocking = `blocked_by`.
- Vocabulary: [GLOSSARY.md](../../../GLOSSARY.md) (**Provider login**, **Provider**, **Agent**).
- Skills: grilling + domain-modeling (HITL), research (research tickets), codebase-design for where the login code lives.

## Decisions so far

- [What Claude subscription credentials can do](issues/30-claude-login-facts.md): `claude auth login` = 8 h access + ~30 day fixed refresh token that rotates (reuse revokes the login); `setup-token` = 1 year, inference only (no usage endpoint); a toddler `CLAUDE_CONFIG_DIR` gives a separate login, headless via paste-the-code, but macOS always uses a Keychain entry; Anthropic terms bar third parties storing or intermediating Claude.ai tokens, so the `claude` CLI should own refresh; `claude auth logout` revokes best-effort.
- [What Codex subscription credentials can do](issues/31-codex-login-facts.md): refresh rotates the refresh token (reuse is fatal), so only one holder may ever refresh: today's copy-into-every-sandbox breaks the host login; access-token-only runs until expiry; headless sign-in via `codex login --device-auth` into a toddler-owned `CODEX_HOME` (file store); quota reads honour that `CODEX_HOME` and may refresh it; `codex logout` revokes best-effort.

## Decisions from the headless plan

Settled 2026-12-15 (the captain's ask: toddler as a standalone CLI that runs headless on a server, in a GitHub or GitLab workflow, and in a Docker container, keeping both a host login and a server login, chosen by configuration).

- **One switch per machine.** `TODDLER_LOGIN=host|server`, as an environment variable or in the machine settings file. Host is the default; no auto-detection from `CI`. The image and CI templates set `server`. The same project config runs on a laptop and in CI. This is how a project picks between the local logins of [issue 72](../7-harness-boundary/issues/72-cli-modes.md) and the standalone ones; it answers the open note from 2026-11-25. [Issue 311](issues/311-login-switch-per-machine.md).
- **Host mode** is unchanged on macOS and also works on Linux, reading `~/.claude/.credentials.json` and `~/.codex/auth.json`. It never stores anything of its own.
- **Server mode, Claude: a setup token only.** Read from `CLAUDE_CODE_OAUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKEN_FILE`, one year, inference only. toddler never stores or renews it, which also settles the terms question under "Not yet specified": toddler stores no Claude.ai token and only hands the token the operator supplied to the `claude` CLI inside the sandbox, Anthropic's documented CI pattern (a judgment, not legal advice). Quota is unknown until a stage runs, then read from the stream. [Issues 312, 313](issues/312-claude-server-login-from-a-setup-token.md).
- **Server mode, Codex: long-lived hosts only.** A toddler-owned `CODEX_HOME` under `TODDLER_HOME`, file store, signed in with `codex login --device-auth`. Hosted CI runs Claude only, because OpenAI asks for one kept `auth.json` per runner and not for public repositories. The subscription-only rule is kept; no API key. [Issue 315](issues/315-codex-home-on-long-lived-servers.md).
- **A sandbox gets an access token only, in both modes.** For Codex the sandbox's `auth.json` carries no refresh token and toddler renews through the app-server before a stage, so one holder ever refreshes. [Issue 314](issues/314-codex-sandboxes-get-an-access-token-only.md).
- **How a secret reaches a sandbox (the PR #105 rule, now a requirement).** Every secret reaches a sandbox only through the setup command's stdin into a private `0600` file. Never a command line, an environment export, a toddler flag, a git remote URL or `.git/config`. Secrets reach toddler only as environment variables or `*_FILE` paths. Tests that guard this are required in issues 312, 321 and 322.
- **Quota in server mode ends the run** with an exit code instead of sleeping ([issue 323](../22-run-on-a-linux-server/issues/323-runs-that-end-on-time.md)).
- **Forge identity in server mode** is a GitHub App token (GitLab: a project access token), pushed through a credential helper; see [spec 22](../22-run-on-a-linux-server/spec.md).

## Not yet specified

- ~~Whether handing a Claude token to sandboxes counts as "intermediating".~~ Answered above: server mode only hands on the operator's setup token.
- ~~How quota reads use the provider login.~~ Server Claude reads `rate_limit_event` stream lines ([issue 313](issues/313-claude-quota-from-stage-streams.md)); Codex reads through the app-server against toddler's `CODEX_HOME`.
- How `toddler doctor` reports login health (expiry, scopes, last renewal) without displaying secrets. Issue 311 covers the mode and source row only; expiry rows are still open.
- What happens to the `CLAUDE_USAGE_TOKEN_COMMAND` / `*_USAGE_COMMAND` overrides and the env vars [agents.ts](../../../src/agents.ts) clears. Unchanged by this plan.
- Two toddler runs (different projects, same machine) renewing the same Codex login at once. Issue 314 renews under the machine lock from [spec 21](../21-multiple-projects/spec.md).

## Out of scope

- GitHub auth in host mode (host `gh`, SSH push): unchanged. Server-mode forge identity is in [spec 22](../22-run-on-a-linux-server/spec.md).
- API keys: still unsupported; subscription logins only.
- The Linux sandbox, containers and CI templates: [spec 22](../22-run-on-a-linux-server/spec.md).
- A toddler-held full Claude login (`claude auth login` stored by toddler) and `toddler logout claude`: server mode uses a setup token only. Reopen if exact quota on long-lived servers is wanted.
- Importing existing host `claude`/`codex` logins.
