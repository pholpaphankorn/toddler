---
title: Label each finding toddler or adult by the host's rule, and check its quote on the base commit
labels: [toddler]
blocked_by: [262, 263]
parent: 19
status: closed
---

## Parent

[Role loops](../spec.md)

## What to build

After the dedupe and before the caps, the host gives each finding one label by four steps, in order. (1) A finding the agent marks adult, or whose steps need a person (a device, a sign-in, consent, money, or a forge setting only a person can switch on), is an `adult` hands-on issue. (2) A finding whose quoted line the host finds on the base commit is a `toddler` issue. The quotable sources are the README, GLOSSARY, AGENTS.md, CLAUDE.md, a spec, an issue, and a closed adult issue's Decision section. A quote the host cannot find on the base commit does not decide the finding. (3) An undecided finding in an askBefore class, or on a path matching `askPaths`, goes to issue 277. (4) Any other undecided finding is a `toddler` issue with a "Decision toddler made" section that records toddler's choice, and the run summary lists it. `askPaths` is a config list of path patterns, empty by default. The host never turns an adult finding into a toddler issue.

## Acceptance criteria

- [ ] A finding whose quoted line is on the base commit is labelled `toddler`.
- [ ] A quote the base commit does not contain does not decide the finding, and the finding goes on to step 3 or 4.
- [ ] A finding a person must do is labelled `adult` as a hands-on issue, whatever its quote says.
- [ ] A finding the agent marks adult is labelled `adult`, and no quote turns it into `toddler`.
- [ ] An undecided finding outside an askBefore class and off `askPaths` is labelled `toddler` with a "Decision toddler made" section, and the run summary lists it.
- [ ] Tests feed findings with quotes taken from a fixture base commit and read the labels back.
