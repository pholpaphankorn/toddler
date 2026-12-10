---
title: toddler skill prints a bundled skill, with to-spec and to-tickets bundled
labels: [toddler]
blocked_by: []
parent: 13
status: closed
---
## Parent

[Planning skills from toddler](../spec.md)

## What to build

`toddler skill <name>` prints the SKILL.md of any skill toddler bundles, from any folder, without a toddler config. to-spec and to-tickets are bundled alongside the existing mattpocock-skills (same v1.3.1 tag, pulled with the existing vendoring script), but no role uses them, so the sandbox doesn't get them. An unknown or missing name exits 1 and lists the bundled skill names. The usage line and the README mention the command in one line each.

## Acceptance criteria

- [ ] `vendor/skills.json` lists `to-spec` and `to-tickets`, and their folders are vendored from mattpocock/skills v1.3.1 by `scripts/vendor-skills.sh`.
- [ ] `toddler skill to-spec` prints the vendored to-spec SKILL.md and exits 0, run from a folder with no toddler config.
- [ ] `toddler skill nope` (and `toddler skill` with no name) exits 1 and lists the bundled skill names.
- [ ] No default role's skills change.
- [ ] A test covers the printed skill and the unknown name.
- [ ] Usage line and README name `toddler skill <name>`.
