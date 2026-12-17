---
name: security-triage
description: Decide whether a scanner alert or a suspected flaw is a real security finding, and whether it may be public. Use before reporting any security finding.
---

# Security triage

An alert is a lead, not a finding. Take each one through these steps in order. Drop it when it fails to locate, reach or reproduce.

1. **Locate**: find the code, dependency or file it names at the base commit.
2. **Reach**: trace untrusted input from its source to the flaw, the way the project actually runs. When it is unclear whether the flaw is real or reachable, verify it with the `fp-check` skill.
3. **Reproduce**: write a repro shell command that exits non-zero while the flaw exists and zero once it is fixed.
4. **Classify**: decide where it may go.
   - **Private**: exploitable and not already public. Set `"private": true`. Its details go nowhere else: not in a title, a public issue, a log line or a later prompt.
   - **Public vulnerability**: already published, such as a dependency advisory. Set `"private": false` and kind `public-vulnerability`.
   - **Hardening**: not exploitable as it stands, but a control is missing. Set `"private": false` and kind `hardening`.
5. **Rate**: set severity from impact and reach, not from the scanner's label.
6. **Deduplicate**: one finding per root cause. Alerts on the same flaw share one fingerprint.

For a dependency alert, check the installed version against the advisory's affected range with the `supply-chain-risk-auditor` skill. For a change to a sensitive path, review the diff with the `differential-review` skill.
