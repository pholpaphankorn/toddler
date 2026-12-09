---
title: A local login that expires or fails to renew mid-run
labels: [wayfinder:grilling, adult]
blocked_by: [142]
parent: 12
status: open
assignee: phol
---
## Question

With the renewal facts in hand, decide what toddler does when a provider's local login expires or a renewal fails during a run: renew it itself and retry the stage, or stop that provider (like a quota stop, with what lifting rule) and carry on with the other one; what a stage that failed on login costs (a round, nothing); what the run log and the end-of-run summary say; and whether any of it needs [spec 6 Provider logins](../../6-provider-logins/spec.md). Decide the scenario tests (A) and smoke steps (C) it adds to [How the overnight tests are built](146-overnight-tests.md).
