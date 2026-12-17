---
name: threat-model
description: Review a project's data flows with the four threat-model questions and STRIDE, and check them against its privacy charter. Use for a weekly threat-model session of the security role.
---

# Threat model

Work from the data flows the session names. Change nothing; the output is findings.

## The four questions

1. **What are we working on?** For each data flow: its source, where it is stored, where it goes, and whether it leaves the machine.
2. **What can go wrong?** Apply STRIDE to each flow.
3. **What are we going to do about it?** A threat that holds becomes one finding. A threat an existing control stops is a note that quotes the control's line.
4. **Did we do a good enough job?** Name the flows you covered and the ones you skipped.

## STRIDE

Ask of every flow:

- **Spoofing**: can someone pass as another person, provider, tracker or forge?
- **Tampering**: can data be changed in transit or at rest: issue text, logs, state, branches?
- **Repudiation**: can an action happen with no record of who did it?
- **Information disclosure**: can data reach a place it should not, a model provider included?
- **Denial of service**: can input stall the run or use up its quota, disk or time?
- **Elevation of privilege**: can untrusted input, such as issue text or agent output, gain a token, a push or a host command?

## Privacy charter

Compare each flow with the charter by data class: what is stored, for how long, and whether it is sent to a model provider. Report a mismatch by data class only. Never quote a value.

## Findings

Triage each threat with the `security-triage` skill before you report it. A threat with no repro command that fails while it holds is a note, not a finding.
