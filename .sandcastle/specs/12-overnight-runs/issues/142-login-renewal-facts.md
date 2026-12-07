---
title: What happens when a local login expires mid-run, and whether toddler can renew it
labels: [wayfinder:research, adult]
blocked_by: []
parent: 12
status: closed
assignee: claude (research subagent)
---
## Question

Building on [claude-login-facts](../../../../docs/research/claude-login-facts.md) and [codex-login-facts](../../../../docs/research/codex-login-facts.md): for Claude Code and Codex, when the access token a sandbox was given expires or its refresh fails during a long run, what does the CLI print (stream lines toddler's `onAgentStreamEvent` sees, exit code), does the host's own local login get refreshed or broken, and can toddler trigger a renewal itself without phol (a CLI command, reading a refreshed token back from the host keychain or `auth.json`) before handing the next sandbox a login? Include Codex's `refresh_token_reused` when several sandboxes hold copies of one refresh token.

## Answer

Research subagent, 2026-12-07. Findings: `docs/research/login-renewal-facts.md` on the unmerged branch [`research/login-renewal-facts`](https://github.com/pholpaphankorn/toddler/blob/research/login-renewal-facts/docs/research/login-renewal-facts.md). No real login was used.

- **A dead login in the sandbox**: both CLIs exit 1 and never recover. Claude streams `authentication_failed` lines and a `result` with `api_error_status: 401`. Codex streams `{"type":"error","message":"Your access token could not be refreshed…"}` and then `turn.failed`. Today `limitSignal` matches none of these lines.
- **Can a sandbox break the host login?** Claude: no (the sandbox only gets the access token). Codex: yes, intermittently. Every sandbox gets the host's refresh token. A copy that refreshes rotates it, and if the host's own next refresh comes after the reuse window (about an hour, per a maintainer and not in the docs), the host gets `refresh_token_reused` and needs `codex login`.
- **Renewing without phol**: the access token can be renewed. For Claude, a host `claude auth status` or any host `claude` call, then re-read the Keychain; this was seen on an older version and is unverified on 2.1.336. For Codex, the app-server call `account/read {"refreshToken":true}` writes to the host `auth.json`. Also check `expiresAt` or the JWT `exp` before each stage. The login itself (Claude about 30 days, Codex undocumented) needs phol, or `claude setup-token` (spec 6 storage).
- **An untested option**: give Codex sandboxes `refresh_token: ""` so that only the host rotates the token, which removes the `refresh_token_reused` risk.
- **Unverified**: the Codex access-token lifetime, the exact reuse window, and whether a refresh invalidates older access tokens.
