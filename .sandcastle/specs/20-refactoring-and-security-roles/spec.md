# Refactoring and security roles

## Problem Statement

toddler's testing loop can find behavioural defects, but projects also need regular architecture reviews and security work. Refactoring and security specialists should identify actionable work and create issues for toddler without implementing changes themselves. Security findings need private handling because this repository is public, and the security review must make explicit what personal data toddler retains or sends to model providers.

## Solution

Add refactoring and security finder roles to the shared role-loop framework in spec 19. The refactoring role reviews architecture and maintainability, then proposes small, ordered refactoring issues. The security role combines host-run automated scans, threat modelling, and bounded red-team review in disposable repositories. Neither role edits project code or commits. Toddler validates, deduplicates, caps, and files their findings through the existing host-side finding gate.

Unpublished, exploitable vulnerabilities go only to a private security advisory where the forge supports it; full details must never enter a public issue, spec, or repository file. If no private advisory is available, retain the finding only in a local, gitignored security file and stop for a person to arrange private disclosure. Public issues may describe already-public dependency vulnerabilities or non-exploitable hardening work without sensitive details.

The security role maintains a privacy charter and threat model covering personal data toddler records or sends to model providers, including issue text, logs, timing history, and Claude/Codex session timestamps; retention duration; and whether each item leaves the Mac. Do not send private vulnerability details to model providers unless the charter explicitly allows it and the person has approved that use.

## User Stories

1. As a maintainer, I want a refactoring role to identify architecture and design improvements as toddler issues, so that the implementation loop can address them without the finder changing code.
2. As a maintainer, I want refactoring findings ordered as reversible, small steps with genuine dependencies, so that toddler can build them safely and incrementally.
3. As a maintainer, I want a security role to combine automated scans, threat modelling, and bounded adversarial testing, so that security concerns are found without granting the role implementation authority.
4. As a maintainer of a public repository, I want unpublished exploitable vulnerabilities handled only in private advisories where supported, so that reports do not disclose vulnerabilities publicly.
5. As a person whose project data is used by toddler or its model providers, I want a privacy charter that names collected data, retention, and whether it leaves the Mac, so that I can understand and constrain that use.
6. As a maintainer, I want both roles to use the shared finding validation, replay, deduplication, caps, and host-side tracker writes, so that they cannot bypass the safety and queue controls in spec 19.

## Implementation Decisions

- Add two loop roles, `refactoring` and `security`, using spec 19's read-only finder stage and finding pipeline. A role returns structured findings; it does not implement, modify the checkout, create branches, or commit.
- The refactoring role uses a hotspot review based on both change frequency and change size, plus the architecture and readability decisions already established in the project. It proposes one reversible Mikado/Tidy First step per finding, identifies prerequisites, and uses adult issues for unresolved design decisions. Schedule a session after every 10 landed issues or 7 days, whichever comes first. Bundle codebase-design, to-tickets, ponytail, and the project's improve-codebase-architecture skill.
- The security role runs host-side dependency audit, secret scanning, and static analysis nightly without an agent. Start an agent session only for new findings or changes to sensitive areas. Run a weekly threat-model review using Shostack's four questions and STRIDE against toddler's data flows. Red-team charters operate only on disposable scratch repositories. Triage findings by locating and verifying them; do not treat a scanner alert alone as a confirmed vulnerability.
- Use the new threat-model and security-triage skills and vetted security-analysis skills such as fp-check, differential-review, and supply-chain-risk-auditor. Preserve applicable licenses for vendored skills; do not redistribute rules whose license does not permit it.
- Keep full details of an unpublished exploitable vulnerability out of public issue files, pull requests, logs, and model prompts. Where private advisories are supported, the host prepares the finding for a private advisory and requires a person with the necessary forge access to create or manage it. That person's step is an adult hands-on issue under spec 19's labelling rule. It says only that a private disclosure needs them, with no details. Otherwise save details only to a gitignored local security file and stop for private disclosure. File public issues only for already-public vulnerabilities or hardening findings that disclose no sensitive details.
- The privacy charter is part of the security role's threat model. For each data class, state its source, whether toddler stores it, retention period, whether it is sent to a model provider or otherwise leaves the Mac, and the purpose. Cover issue text, logs, timing history, and Claude/Codex session timestamps. Treat private vulnerability details as prohibited model input unless the charter explicitly permits them and a person has approved that use.
- Security findings use the shared host-side gate and role caps from spec 19. Apply a bounded session only when an agent is needed; scanner results and threat-model work must not bypass finding shape checks, deduplication, or the configured daily and open-issue limits.
- Neither role may make product changes. Their output is issues for the implementation-review loop; security disclosure is handled privately and is not a public toddler issue.

## Testing Decisions

- Test externally visible role behavior using fake agents, scanner fixtures, and the files tracker: roles emit structured findings and make no changes to the source checkout.
- Test that the refactoring role proposes reversible steps and preserves blocker relationships between dependent steps.
- Test that a scanner alert is not filed as a confirmed vulnerability without verification, and that red-team execution is restricted to disposable repositories.
- Test the privacy charter against realistic data classes and assert that prohibited issue text, logs, timing history, session timestamps, and unpublished vulnerability details do not enter model input or public issue files.
- Test the private-disclosure path: an exploitable unpublished finding is withheld from public tracker writes and logs, prepared for a private advisory when supported, and otherwise retained only in the gitignored local location with a person-required stop.
- Reuse spec 19's finder-stage, deduplication, replay, cap, and tracker-write tests; add role-specific coverage at the highest host seam that exercises the actual finding destination.

## Out of Scope

- Implementing fixes found by either role; the implementation-review loop handles those issues.
- Public disclosure of unpublished vulnerabilities or automatic creation of a public issue containing their details.
- A separate privacy role; privacy is handled by the security role's charter and threat model.
- Running red-team exercises against production systems or repositories containing real credentials.
- Changing the shared finding protocol, deduplication, or tracker-write architecture defined by spec 19.

## Further Notes

- Issues in this spec depend on the role-loop framework (spec 19, issues 260–277) and the last readable-layout issue 229.
- The private-advisory workflow may require repository permissions and a person to create or manage the advisory. Without private advisory support, the role must stop rather than expose sensitive details.
- Keep scanner rules and vendored skill materials within their licenses; Semgrep community rules are not to be redistributed.
