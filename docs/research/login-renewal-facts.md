# What happens when a local login expires mid-run, and whether toddler can renew it

Research for [ticket 142](../../.sandcastle/specs/12-overnight-runs/issues/142-login-renewal-facts.md) (spec 12, overnight runs). Researched 2026-12-07.

Builds on [claude-login-facts](claude-login-facts.md) and [codex-login-facts](codex-login-facts.md). Facts already there (token lifetimes, endpoints, scopes, the legal reading, logout/revoke) are not repeated, only cited.

Question: for Claude Code and Codex, when the access token a sandbox was given expires, or its refresh fails, during a long run: (1) what the CLI prints in the mode toddler runs it in, and its exit code; (2) whether the host's own local login gets refreshed or broken by the sandbox; (3) whether toddler can renew the login without phol before handing the next sandbox a login; (4) when Codex's `refresh_token_reused` triggers if several sandboxes hold one refresh token, and what each copy sees.

Method:

- Versions installed: Claude Code **2.1.336**, `codex-cli` **0.174.0**, `@ai-hero/sandcastle` 0.14.0.
- Claude Code docs fetched 2026-12-07: [errors](https://code.claude.com/docs/en/errors), [authentication](https://code.claude.com/docs/en/authentication), [headless](https://code.claude.com/docs/en/headless), [Agent SDK TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript).
- Codex source at tag `rust-v0.174.0`, commit [`2d42293d`](https://github.com/openai/codex/tree/2d42293d1d32079068f1e4ed8aa70fdbf146ec01) (matches the installed CLI). Codex docs: [CI/CD auth](https://learn.chatgpt.com/docs/auth/ci-cd-auth). GitHub issues on `openai/codex`, including one comment by an OpenAI maintainer.
- toddler today: `src/providers/claude.ts`, `src/providers/codex.ts`, `src/stage.ts`, and sandcastle's `dist/index.js` / `dist/chunk-H2PEFS4W.js` (how stream lines and exit codes become a stage error).
- Two probes with **fake** credentials only, each in an empty temp config dir (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`), so phol's logins were never read or touched. No `login`, `logout`, `setup-token` or `auth status` was run against a real login.

Legend: **[doc]** official documentation, **[src]** first-party source at the commit above, **[probe]** observed locally with fake credentials, **[maintainer]** a comment by a vendor employee on GitHub (not documentation), **[prior]** from the earlier research notes, **[unverified]** inferred or not tested; can be wrong or change without notice.

Source shorthand (all at `2d42293d`): `manager.rs` = [`codex-rs/login/src/auth/manager.rs`](https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/login/src/auth/manager.rs), `storage.rs` = [`codex-rs/login/src/auth/storage.rs`](https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/login/src/auth/storage.rs), `client.rs` = [`codex-rs/core/src/client.rs`](https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/core/src/client.rs), `exec/lib.rs` = [`codex-rs/exec/src/lib.rs`](https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/exec/src/lib.rs), `jsonl.rs` = [`codex-rs/exec/src/event_processor_with_jsonl_output.rs`](https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/exec/src/event_processor_with_jsonl_output.rs).

---

## 0. How toddler hands out logins today

- **Claude** (`claudeAdapter.buildAgent`): each stage calls `claudeToken()`, which reads `claudeAiOauth.accessToken` from the host Keychain entry `Claude Code-credentials` (or `~/.claude/.credentials.json`) and passes it as `CLAUDE_CODE_OAUTH_TOKEN`. Only the **access token** goes in. `expiresAt` is not looked at.
- **Codex** (`codexAdapter.buildAgent`): each stage calls `codexAuth()`, which copies the host `~/.codex/auth.json` `tokens` object, **refresh token included**, plus `last_refresh`, into the sandbox's `$HOME/.codex/auth.json`. That file is thrown away with the sandbox.
- Both are read **once per stage**, at `buildAgent` time in `stage.ts`. So a renewal that lands on the host between stages is picked up by the next stage, never by one already running.
- Sandcastle runs `claude --print --verbose --output-format stream-json …` and `codex exec --json --dangerously-bypass-approvals-and-sandbox -m …`. On a non-zero exit it throws `AgentError("<provider> exited with code N:\n<detail>")`. `<detail>` is stderr, else the last stream error, else the result text. `stage.ts` wraps that in `StageFailure`. `onAgentStreamEvent` gets every stdout line as `{type:"raw", line}`; today only `limitSignal` looks at them.

## 1. What the CLI prints when the sandbox's token dies

### Claude Code (`-p --output-format stream-json`)

- **[doc]** A sandbox login set by `CLAUDE_CODE_OAUTH_TOKEN` is never refreshed. "Claude Code keeps sending the value you set after a request fails with a 401, rather than switching to a stored login's token" ([errors#oauth-token-revoked-or-expired](https://code.claude.com/docs/en/errors#oauth-token-revoked-or-expired)). **[prior]** The refresh strategy for an env token is `"none"`.
- **[doc]** In `-p` and the Agent SDK, an expired or revoked token reads `Failed to authenticate. API Error: 401 OAuth access token has expired ...` or `Failed to authenticate: OAuth token revoked. Please log in again or contact your administrator.`, and the structured error code is `authentication_failed` (same section).
- **[doc]** A _stored_ login whose refresh token is rejected reads `Failed to authenticate: OAuth session expired and could not be refreshed`. One that hit its 30-day limit reads `… reached its time limit`. Both are `authentication_failed` ([errors#login-expired](https://code.claude.com/docs/en/errors#login-expired)). A sandbox never sees these, because it holds no stored login.
- **[doc]** `Failed to refresh OAuth token: another Claude Code process is refreshing it …` is `server_error`, not `authentication_failed`, and is "usually transient". It applies only to stored logins (the host), not to an env token.
- **[doc]** Exit code: "exits with code 0 on success and a non-zero code when the run fails … When a failure happens inside the run, such as missing authentication, Claude Code prints the failure as the result on stdout" ([headless](https://code.claude.com/docs/en/headless)).
- **[probe]** With a fake `CLAUDE_CODE_OAUTH_TOKEN` in an empty `CLAUDE_CONFIG_DIR`, the exact stream was:
  1. `{"type":"system","subtype":"init",…}`
  2. two `{"type":"system","subtype":"api_retry","attempt":1|2,"max_retries":10,"error_status":401,"error":"authentication_failed",…}` lines, about 2 s in total
  3. `{"type":"assistant","error":"authentication_failed","message":{"model":"<synthetic>","content":[{"type":"text","text":"Failed to authenticate. API Error: 401 OAuth access token is invalid."}],…}}`
  4. `{"type":"result","subtype":"success","is_error":true,"result":"Failed to authenticate. API Error: 401 OAuth access token is invalid.","terminal_reason":"api_error","api_error_status":401,…}`
  5. **exit code 1**, empty stderr.

  The token was invalid, not expired, so the text says `is invalid`. The docs give `has expired` for an expired token. The structure and the `authentication_failed` code are the same either way. Note that `subtype` is `"success"` even though `is_error` is `true`.

- **What toddler sees [src: sandcastle]:** sandcastle turns `result` with `is_error:true` into a stream error, so the stage fails with `claude exited with code 1:\nFailed to authenticate. API Error: 401 …`. The stable signal for `onAgentStreamEvent` is a raw line with `"error":"authentication_failed"` on a `system/api_retry` or `assistant` event, or `"api_error_status":401` on the `result`. Today `limitSignal` ignores all of these.
- **Mid-stage expiry [doc + unverified]:** if the 8-hour access token ([prior]) runs out partway through a stage, the next model request gets the 401 above and the stage ends the same way. The sandbox has no way to recover, and work since the last commit is left in the worktree.

### Codex (`codex exec --json`)

- **[src]** On an HTTP 401, `client.rs` L3393-3500 runs `UnauthorizedRecovery` (`manager.rs` L2052-2232). Step 1 reloads `auth.json` from disk if the account id still matches. Step 2 calls the refresh endpoint. A permanent refresh failure becomes `CodexErr::RefreshTokenFailed`, which is never retried (`protocol/src/error.rs` L521) and maps to `CodexErrorInfo::Unauthorized` (L632).
- **[src]** Before that, every `AuthManager::auth()` call refreshes proactively when the access-token JWT `exp` is within 5 minutes (`manager.rs` L2714-2728, L3705-3723). If that refresh fails, it is only logged (`ERROR codex_login::auth::manager: Failed to refresh token: …` on stderr) and the old token is still sent. A permanent failure is cached per credential, so later attempts fail fast with no network call (`manager.rs` L3071-3085, L3600-3606).
- **[src]** The messages are `manager.rs` L235-240:
  - `refresh_token_expired`: "Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again."
  - `refresh_token_reused`: "… because your refresh token was already used. Please log out and sign in again."
  - `refresh_token_invalidated`: "… because your refresh token was revoked. …"
  - any other 401 or `invalid_grant`: "Your access token could not be refreshed. Please log out and sign in again."
- **[src]** `exec --json` writes a non-retrying error as `{"type":"error","message":…}` (`jsonl.rs` L451-461), then `{"type":"turn.failed","error":{"message":…}}` (L543-561). `exec` exits **1** when it saw a non-retry error or a failed turn (`exec/lib.rs` L1484-1501, L1554-1555).
- **[probe]** With a fake `auth.json` (an access-token JWT already past `exp`, a fake refresh token) in an empty `CODEX_HOME`:
  - stdout was exactly `{"type":"thread.started",…}`, `{"type":"turn.started"}`, `{"type":"error","message":"Your access token could not be refreshed. Please log out and sign in again."}`, `{"type":"turn.failed","error":{"message":"Your access token could not be refreshed. Please log out and sign in again."}}`
  - **exit code 1**
  - stderr: several `ERROR codex_login::auth::manager: Failed to refresh token: …` lines, plus a 401 log line.

  The fake refresh token got the generic message. A real reused or expired token gets the more specific text above.

- **What toddler sees [src: sandcastle]:** sandcastle's Codex parser maps `turn.failed` to a stream error. Because stderr is not empty, the `AgentError` text is the **stderr log noise**, not the clean message. The reliable signal is the raw stdout line `{"type":"error"|"turn.failed", …"could not be refreshed"…}`. Matching on the phrase `Your access token could not be refreshed` covers every refresh-failure reason.

## 2. Does the sandbox refresh or break the host's login?

### Claude: no

- **[doc + prior]** The sandbox holds only an access token and never refreshes it, so it cannot touch the host's refresh token. The host login is refreshed only by host-side Claude Code processes (phol's own sessions, or a toddler call into the `claude` binary). Those coordinate through a shared refresh lock ([errors](https://code.claude.com/docs/en/errors), "Could not refresh your login because another Claude Code process is refreshing it").
- **[unverified]** It is not known whether a host-side refresh invalidates the _previous_ access token before its `exp`. If it did, a sandbox would get a 401 mid-stage whenever phol's own Claude refreshed. No source says either way. The docs' wording ("an expired token means the automatic refresh failed mid-session") suggests old access tokens simply run until `exp`.

### Codex: yes, it can break the host login

- **[src]** The sandbox gets the host's refresh token. When its access token comes within 5 minutes of `exp`, the sandbox's Codex refreshes, gets a new pair, and writes it to the **sandbox's** `auth.json` (`persist_tokens`, `manager.rs` L1760-1803). That file is deleted with the sandbox, so the rotated refresh token is lost and the host keeps the old one.
- **[maintainer]** The server lets a refresh token be reused "multiple times over a limited time window (on the order of an hour) before it is permanently invalidated" ([openai/codex#10332 comment](https://github.com/openai/codex/issues/10332#issuecomment-3831635259), OpenAI contributor, 2026-02-01). Not in any official doc; the window length is approximate.
- **Consequence [src + maintainer, unverified end to end]:** if the host (phol's Codex, or toddler's own `codex app-server` quota read, which refreshes proactively too, see [prior] codex-login-facts §4) refreshes with the old refresh token **within about an hour** of the sandbox's refresh, it still gets a valid new pair and nothing breaks. If the host's first refresh comes **later than that**, it gets `refresh_token_reused`, cached as permanent, and **the host login is dead until `codex login`**. So the breakage is intermittent. That fits "re-login needed now and then".
- **[src]** The same holds between sandboxes: each later stage copies the host's (now stale) refresh token.
- **[src]** In 0.174 the host side has a cross-process `auth.lock` file lock around the read-compare-write of `auth.json` (`storage.rs` L193-232, `compare_and_save`). The 0.163 note said there was none. The lock covers only processes sharing **one** `CODEX_HOME`. It cannot help a sandbox whose copy lives in its own `$HOME/.codex`.
- **[src, open issue]** [openai/codex#62688](https://github.com/openai/codex/issues/62688): `codex app-server` exits on stdin EOF or SIGTERM without waiting for an in-flight _background_ refresh, which can leave the retired refresh token in `auth.json`. toddler's `codexRpc` ends stdin and sends SIGTERM as soon as it has a reply. The refresh that `account/rateLimits/read` triggers runs inside the request (via `auth()`), before the reply. So toddler's quota read is probably not hit by this, but a background refresh in the same process would be. **[unverified]**

## 3. Can toddler renew without phol?

### Claude

- **Re-read the Keychain before each stage: already done.** toddler reads a fresh `accessToken` per stage (§0). What it lacks is a check of `expiresAt` (same JSON, not secret). If the host token has expired, or has less life left than a stage may take, toddler hands out a dead token.
- **Make the official binary refresh the host login.** **[prior, cli]** On 2.1.306, `claude auth status --json` with an expired access token refreshed it (seen once). **[unverified]** on 2.1.336; not re-run here, to keep phol's login untouched. Any real `claude -p` call on the host also refreshes, but it costs a model request. After a refresh, re-read the Keychain. Run renewals one at a time; Claude Code's own refresh lock also serializes them.
- **What cannot be renewed headless:** the claude.ai login itself, about 30 days from sign-in and not sliding ([prior]). **[doc]** `claude auth status --text` (v2.1.318+) prints `Sign-in ends: between <date> and <date> (…)`, and "Using Claude Code doesn't extend the login". A `claude -p` run with text output prints `Warning: this sign-in` on stderr once the later date is under 10 days away ([authentication#check-when-a-stored-login-ends](https://code.claude.com/docs/en/authentication#check-when-a-stored-login-ends)). toddler can read that date and stop Claude, or warn ahead of time, but needs phol for `/login`.
- **Long-lived token: `claude setup-token`.** **[doc]** One year, inference-only, set as `CLAUDE_CODE_OAUTH_TOKEN`, the documented choice "For automation that can't sign in interactively" ([errors#login-expired](https://code.claude.com/docs/en/errors#login-expired), [authentication#generate-a-long-lived-token](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token)). It needs phol once a year and toddler would have to store it (spec 6 territory). It cannot call `/api/oauth/usage`, which needs `user:profile` ([prior] claude-login-facts §2), so toddler's quota read would need another source.
- **Not an option:** toddler calling the token endpoint with the host refresh token itself. It races Claude Code's rotation and can revoke the whole login, and the legal text rules it out ([prior] claude-login-facts §4).

### Codex

- **Force a refresh through the official binary: yes.** **[src]** App-server `account/read` with `{"refreshToken": true}` runs `AuthManager::refresh_token()` (a forced refresh) before replying, in managed (file) auth mode (`app-server-protocol/src/protocol/v2/account.rs` L609-620, `app-server/src/request_processors/account_processor/workspace_routing.rs` L265-267, `account_processor.rs` L1120-1133). The legacy `getAuthStatus` with `refreshToken: true` does the same. The result is written to the host `auth.json` under `auth.lock`. toddler already has `codexRpc`, so this is one call. **[unverified]** not run against a real login.
- **`codex login status` does not refresh.** **[src]** It only loads stored auth and prints `Logged in using ChatGPT` (`cli/src/login.rs` L523-555).
- **Re-read `~/.codex/auth.json` before each stage: already done.** It picks up whatever the host last wrote.
- **Stop sandboxes from rotating [src, unverified as a toddler mode]:** write the sandbox `auth.json` with `refresh_token: ""`. The field must be present; an empty string deserializes ([prior] codex-login-facts §2). The sandbox then cannot rotate anything. It runs on the access token until `exp` and then fails with the generic "could not be refreshed" message above. Combined with a host refresh before each stage (above), whenever the host token has less life left than a stage may take, the host stays the **only** holder that rotates. That removes the `refresh_token_reused` risk from §2. The access-token lifetime is **[unverified]**. No doc or source constant gives it, and Codex reads it from the JWT `exp`. toddler can read `exp` from the same JWT it already copies, without sending it anywhere.
- **What cannot be renewed headless:** an expired, reused or revoked refresh token. All three say "Please log out and sign in again" and need `codex login` (browser or device code). The refresh-token lifetime is undocumented ([prior]).

## 4. Codex `refresh_token_reused` with several copies of one refresh token

- **When it triggers [src + maintainer]:** the server returns `refresh_token_reused` when a refresh token that was already exchanged is presented again **after** the reuse grace window (about an hour per the maintainer, [unverified]). Inside the window, a second exchange of the same token returns a normal new pair ([maintainer], same comment). Codex classifies the code as permanent (`manager.rs` L1866-1888) and caches it per credential.
- **When a copy presents its token [src]:** only when it refreshes: (a) proactively, on any `auth()` call once the access token is within 5 minutes of `exp`, or when `exp` cannot be parsed and `last_refresh` is older than 8 days; (b) on a 401, after a reload of its own `auth.json`; (c) on a forced refresh (`account/read refreshToken:true`, `codex login` flows). So copies that all start from the same host tokens all try to refresh around the **same time**, near the shared access token's `exp`. They differ only by when each happens to make a request.
- **What each copy sees [src, with the window from maintainer]:**
  - **First copy to refresh** (sandbox or host): gets a new pair and carries on. If it is a sandbox, the new pair dies with it.
  - **Other copies within the window:** also get valid new pairs; they fork into separate token chains. **[unverified]** whether all those chains stay valid afterwards.
  - **Other copies after the window, with the access token not yet expired:** the proactive refresh fails with `refresh_token_reused`, which is only logged to stderr. Requests keep using the still-valid access token until `exp`.
  - **Other copies after the window, with the access token expired:** the next model request gets a 401. Recovery reloads `auth.json`, which is unchanged in a sandbox, then refreshes, which hits the cached permanent failure. stdout gets `{"type":"error","message":"Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again."}` and `turn.failed`, and `codex exec` exits 1.
  - **The host copy** behaves the same way. Its login stays broken for phol's interactive Codex too, until `codex login`. A failed host refresh also makes toddler's quota read fail.
- **[unverified]** Whether the server, on detecting reuse, also revokes the _winning_ chain (classic OAuth reuse detection revokes the whole token family). The maintainer comment does not say. Field reports with `refresh_token_invalidated` shortly after a fresh login ([#40267](https://github.com/openai/codex/issues/40267)) show such revocations happen in some cases, but not that reuse causes them.
- **[doc]** The official guidance matches all this without stating the rule: "Use one `auth.json` per runner or per serialized workflow stream", "Do not share the same file across concurrent jobs or multiple machines", and reseed if "another machine or concurrent job rotated the token first" ([CI/CD auth](https://learn.chatgpt.com/docs/auth/ci-cd-auth)).

---

## Summary for the spec (facts, not decisions)

1. **Detecting a login failure in a stage.** Claude: a raw line with `"error":"authentication_failed"` (on `system/api_retry` or `assistant`), then a `result` with `is_error:true` and `api_error_status:401`, then exit 1. Codex: a raw `{"type":"error"|"turn.failed"}` line containing `Your access token could not be refreshed`, then exit 1. Neither is retried inside the CLI. Neither can recover inside the sandbox.
2. **Claude sandboxes cannot hurt the host login.** **Codex sandboxes can**: each copies the host refresh token, rotates it near access-token expiry, and throws the result away. A host refresh more than about an hour later then fails with `refresh_token_reused` and the host needs `codex login`.
3. **Renewal without phol** works for the _access token_ on both: Claude via `claude auth status` (seen once on an older version) or any host `claude` call, then re-read the Keychain; Codex via app-server `account/read {refreshToken:true}`, then re-read `auth.json`. Check `expiresAt` / JWT `exp` before each stage. It does **not** work for an expired, reused or revoked _refresh token / login_ (Claude about every 30 days, warned through `auth status`; Codex undocumented). Those need phol, or for Claude a once-a-year `setup-token` (inference-only, needs storage from spec 6).
4. **Giving Codex sandboxes `refresh_token: ""`** (access token only) would make the host the only process that rotates. That removes the `refresh_token_reused` risk, at the price of a stage failing if it outlives the access token. Unverified as a toddler mode.
