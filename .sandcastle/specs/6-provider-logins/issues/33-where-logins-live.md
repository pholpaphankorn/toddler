---
title: Where toddler keeps its provider logins
labels: [wayfinder:grilling, adult]
blocked_by: [30, 31]
parent: 6
status: closed
---
## Question

Where and how toddler stores each provider login per machine: location (e.g. a toddler config dir), file vs macOS Keychain (with a headless-friendly default), permissions, and whether it is the provider CLI's own format inside a toddler-owned `CLAUDE_CONFIG_DIR` / `CODEX_HOME` or toddler's own format.

## Answer

Answered 2026-12-15 from the headless-toddler plan of 2026-12-15.

- **Host mode:** toddler stores nothing. It reads Claude from the Keychain or `~/.claude` (on Linux, `~/.claude/.credentials.json`) and Codex from `~/.codex/auth.json`.
- **Server mode, Claude:** toddler stores nothing. The setup token comes from `CLAUDE_CODE_OAUTH_TOKEN` or the file named by `CLAUDE_CODE_OAUTH_TOKEN_FILE`; it is the operator's secret, kept in their secret store.
- **Server mode, Codex:** the provider CLI's own file store in a toddler-owned `CODEX_HOME` at `$TODDLER_HOME/codex`, mode `0700` folder and `0600` file, one per machine, shared across projects. Seeded once from `CODEX_AUTH_JSON_FILE` only when missing. No Keychain, so it works headless. toddler cannot tell whether the home persists, so it stops Codex when the home holds no login and no seed is given, and refuses a seed on a GitHub-hosted runner; hosted CI runs Claude only.
- No toddler-own credential format and no toddler-owned `CLAUDE_CONFIG_DIR`. [Issue 315](315-codex-home-on-long-lived-servers.md).
