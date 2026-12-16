---
title: Build toddler's own sandbox profile that denies localhost and Keychain when phol sets them off
labels: [toddler, on-hold]
blocked_by: [240, 244]
parent: 17
status: open
---

## Parent

[Parent control](../spec.md)

## What to build

Write toddler's own Seatbelt profile on Sandcastle's public bind-mount provider, so the `localhost` and `keychain` rules can be enforced. When `keychain` is off, the sandbox is denied the `com.apple.SecurityServer` Mach service, which the login keychain uses. When `localhost` is off, the sandbox may connect to the proxy's own port and to no other localhost port. The profile is kept up to date by hand as Sandcastle's profile changes; the issue records the Sandcastle version it was built from.

## Acceptance criteria

- [ ] With `keychain` off, a stage cannot reach the SecurityServer service, and with it on the service is reachable.
- [ ] With `localhost` off, a stage cannot connect to a localhost port other than the proxy's, and the proxy port still works.
- [ ] curl, git, Node's fetch and Apple's TLS still work through the proxy when the Keychain rule is on.
- [ ] The profile names the Sandcastle version it was built from.
- [ ] Checked on macOS only, in a disposable repository, with no real Keychain item read.
