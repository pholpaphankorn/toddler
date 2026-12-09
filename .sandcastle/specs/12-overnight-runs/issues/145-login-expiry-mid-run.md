---
title: A local login that expires or fails to renew mid-run
labels: [wayfinder:grilling, adult]
blocked_by: [142]
parent: 12
status: closed
assignee: phol
---
## Question

With the renewal facts in hand, decide what toddler does when a provider's local login expires or a renewal fails during a run: renew it itself and retry the stage, or stop that provider (like a quota stop, with what lifting rule) and carry on with the other one; what a stage that failed on login costs (a round, nothing); what the run log and the end-of-run summary say; and whether any of it needs [spec 6 Provider logins](../../6-provider-logins/spec.md). Decide the scenario tests (A) and smoke steps (C) it adds to [How the overnight tests are built](146-overnight-tests.md).

## Answer

Grilled with phol, 2026-12-09. Builds on [the renewal facts](142-login-renewal-facts.md).

- **Telling a login failure apart.** Each provider adapter gets a `loginSignal(line)` next to `limitSignal`. It matches Claude's `authentication_failed` / `api_error_status: 401` stream lines and Codex's "access token could not be refreshed" error. The research's lines are the test fixtures.
- **Renewing before each stage.** Before handing a sandbox a login, toddler checks how long the access token has left (Claude `expiresAt`, Codex JWT `exp`). With less than 2 h left, it renews on the host: Claude through a host `claude auth status` and then a fresh Keychain read, Codex through app-server `account/read {"refreshToken":true}`. Claude's method is unverified on 2.1.336, so the fix opens with a by-hand check (an `adult` issue blocking it). If the check fails, Claude skips this step and relies on the next two.
- **A stage that fails on login.** Toddler renews once on the host and retries that stage once. If the renewal fails, or the retry fails on login again, that provider is stopped and the job goes back to ready for the other provider. The failed stage costs nothing: no review round, and it doesn't count toward the 6 stage failures in a row ([143](143-agent-fixable-failures.md)).
- **Lifting a login stop.** A login stop lifts once a fresh host login check passes, checked on the quota-read timer. This holds both mid-run and at startup, where it replaces today's permanent `quotas.lock`. With every provider login-stopped, the run sleeps and does not end. Whether that sleep needs an upper limit belongs to [Waits that never end](147-waits-that-never-end.md).
- **Codex `refresh_token_reused`.** Codex sandboxes get `refresh_token: ""`, so only the host rotates the token and a sandbox can't break phol's login. A long stage whose access token runs out fails on login and is handled as above. This comes after a by-hand check that Codex runs, and fails the way `loginSignal` expects, without a refresh token. If the check fails, keep today's copies and rely on the retry and lifting rules.
- **Spec 6** is not needed. Only a full login running out (Claude about 30 days) needs phol, and that is a stop until phol logs in again.
- **Run log and summary.** The log gets `[login] <provider> renewed` and `[login] <provider> stopped: login expired; run <signIn.login command>`. The end-of-run summary lists every provider still login-stopped, with that command.
- **Glossary.** **Needs attention** now says it is never caused by a provider losing its local login.

**Scenario tests (A) for [146](146-overnight-tests.md).**
1. A stage prints a login-failure line once. The renewal succeeds, the stage is retried, and the issue lands in the same run. `reviewRounds` and the failures-in-a-row count are unchanged.
2. The renewal fails. The provider is stopped, the other provider takes the job, the issue lands, nothing is parked, and the `RunOutcome` lists the login stop with its sign-in command.
3. The retry fails on login again. Same end as 2.
4. Both providers lose their login. The run sleeps instead of ending and nothing is parked. Once the login check passes, the stop lifts and the issue lands.
5. A token with less than 2 h left is renewed before the stage. One with more left is not.
6. A provider with no login at startup is stopped, then lifted once its login check passes.
- Adapter unit tests: `loginSignal` matches the research lines and nothing in an ordinary failing stream, and Codex's sandbox `auth.json` carries `refresh_token: ""`.
- Which file and fixture hold them stays with 146.

**Smoke step (C) for [146](146-overnight-tests.md).** The scripted fake `claude` prints the 401 stream line and exits 1 on its first call, and a fake `claude auth status` stands in for the renewal. The issue lands after the retry. The case where renewal fails and the run carries on with Codex stays in (A) only.
