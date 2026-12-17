---
title: Add a security finder role with private disclosure
labels: [toddler]
blocked_by: [229, 260, 265, 267, 276, 277]
parent: 20
status: closed
---

## Parent

[Refactoring and security roles](../spec.md)

## What to build

A maintainer can enable a security loop that runs dependency, secret, and static-analysis scans on the host without an agent, then uses bounded agent review only for new findings or sensitive changes. It performs weekly threat modelling and red-team exercises only in disposable repositories, verifies findings before triage, and never implements fixes. An unpublished exploitable vulnerability is prepared only for a private security advisory where supported; if private disclosure is unavailable, the loop stores details only in a gitignored local file and stops for a person. It never puts those details in public issues, logs, or model prompts. Each step that needs a person with forge access becomes an adult hands-on issue that says only that a private disclosure needs them. The role uses spec 19's finding gate, labelling rule and caps.

## Acceptance criteria

- [ ] Dependency, secret, and static-analysis scans run without granting the scanner agent access to the repository.
- [ ] Agent sessions start only for new security findings or changes to configured sensitive areas.
- [ ] Weekly threat modelling covers toddler's data flows using the four threat-model questions and STRIDE.
- [ ] Red-team charters run only against disposable scratch repositories and use no real credentials or production data.
- [ ] Scanner alerts are verified before they are treated as confirmed findings.
- [ ] Unpublished exploitable vulnerabilities never appear in public tracker issues, pull requests, logs, or model inputs.
- [ ] Where private advisories are supported, the workflow prepares a private advisory and requires a person with forge access to create or manage it.
- [ ] Without private advisory support, full details remain only in a gitignored local security file and the loop stops for private disclosure.
- [ ] Public issues are limited to already-public vulnerabilities and non-sensitive hardening work.
- [ ] A finding that needs private disclosure is written as an adult hands-on issue whose text holds no vulnerability details.
- [ ] Findings use the shared validation, deduplication, labelling, and cap gates, and tests verify each private/public destination boundary.
