---
title: Build toddler's own sandbox profile that denies localhost and Keychain when phol sets them off
labels: [toddler]
blocked_by: [240, 244]
parent: 17
status: closed
---

## Parent

[Parent Controls](../spec.md)

## What to build

Write toddler's own Seatbelt profile on Sandcastle's public bind-mount provider, so the `localhost` and `keychain` rules can be enforced. When `keychain` is off, the sandbox is denied the `com.apple.SecurityServer` Mach service, which the login keychain uses. When `localhost` is off, the sandbox may connect to the proxy's own port and to no other localhost port. The profile is kept up to date by hand as Sandcastle's profile changes; the issue records the Sandcastle version it was built from.

## Acceptance criteria

- [ ] With `keychain` off, a stage cannot reach the SecurityServer service, and with it on the service is reachable.
- [ ] With `localhost` off, a stage cannot connect to a localhost port other than the proxy's, and the proxy port still works.
- [ ] curl, git, Node's fetch and Apple's TLS still work through the proxy when the Keychain rule is on.
- [ ] The profile names the Sandcastle version it was built from.
- [ ] Checked on macOS only, in a disposable repository, with no real Keychain item read.

## Result

Built by hand on this Mac, outside toddler's queue, because a queued stage already runs inside Seatbelt and macOS refuses to nest it. The rules are `confineProfile` in `src/proxy.ts`, built from Sandcastle 0.19.0 (`sandcastleProfileVersion`; a test fails when the installed release differs). `tests/seatbelt-profile.test.ts` checks them in a real Seatbelt sandbox on a disposable repository: the SecurityServer Mach service is refused with `keychain` off and reached with it on (a bare `bootstrap_look_up`, so no Keychain item is read), a localhost port other than the proxy's is refused with `localhost` off, and curl, git and Node's fetch reach a local TLS server through the proxy with the Keychain rule on.
