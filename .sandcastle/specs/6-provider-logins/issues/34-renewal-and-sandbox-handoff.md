---
title: How provider logins stay fresh and what a sandbox receives
labels: [wayfinder:grilling, adult]
blocked_by: [30, 31, 32]
parent: 6
status: closed
---
## Question

Who renews each provider login and when (toddler itself vs the provider CLI run against toddler's store; before each stage, on expiry, on a failed call), how renewals are written back safely, and exactly which credential each sandbox gets (per the "shortest-lived credential that works" rule) so a refresh inside a sandbox can never invalidate the login.

## Answer

Answered 2026-12-15 from the headless-toddler plan of 2026-12-15.

- **Claude:** the host `claude` CLI owns renewal in host mode (toddler only triggers the existing expired-login check); a setup token is never renewed. A sandbox gets an access token only, never a refresh token.
- **Codex:** the login's own home holds the only refresh token (`~/.codex` in host mode, toddler's `CODEX_HOME` in server mode). Before a stage, if the access token has less than the stage timeout left, toddler renews it through the app-server run against that home under the machine lock, so Codex writes it in place and toddler keeps no copy, and gives the sandbox an `auth.json` with the access token and no refresh token. A refresh inside a sandbox therefore cannot invalidate the login in that home ([issue 314](314-codex-sandboxes-get-an-access-token-only.md)).
- **Handoff path:** every credential reaches a sandbox only through the setup command's stdin into a private `0600` file, never a command line, an environment export, a toddler flag, a git remote URL or `.git/config` ([issues 312, 314](312-claude-server-login-from-a-setup-token.md), plus [321](../../22-run-on-a-linux-server/issues/321-bubblewrap-sandbox.md) and [322](../../22-run-on-a-linux-server/issues/322-credential-free-git-on-servers.md)).
- **Mid-run failure:** renew once; if that fails, stop that provider for the run (unchanged).
