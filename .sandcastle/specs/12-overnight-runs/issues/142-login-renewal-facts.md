---
title: What happens when a local login expires mid-run, and whether toddler can renew it
labels: [wayfinder:research, adult]
blocked_by: []
parent: 12
status: open
assignee: claude (research subagent)
---
## Question

Building on [claude-login-facts](../../../../docs/research/claude-login-facts.md) and [codex-login-facts](../../../../docs/research/codex-login-facts.md): for Claude Code and Codex, when the access token a sandbox was given expires or its refresh fails during a long run, what does the CLI print (stream lines toddler's `onAgentStreamEvent` sees, exit code), does the host's own local login get refreshed or broken, and can toddler trigger a renewal itself without phol (a CLI command, reading a refreshed token back from the host keychain or `auth.json`) before handing the next sandbox a login? Include Codex's `refresh_token_reused` when several sandboxes hold copies of one refresh token.
