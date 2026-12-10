---
title: The files tracker picks only issues labelled toddler
labels: [toddler]
blocked_by: []
parent: 13
status: open
---
## Parent

[Planning skills from toddler](../spec.md)

## What to build

On the files tracker, toddler picks an open issue file only when its `labels` include the configured issue label (default `toddler`), matched without regard to case, as GitHub and GitLab issues already are. An unlabelled open file is a draft: toddler doesn't pick it, but it still counts as a blocker for issues that list it. `adult` still wins over `toddler`, and `blocked` / `on-hold` still hold an issue back. Forge trackers don't change.

The files issue template that `setup` writes starts with `labels: [toddler]`, and its note says: only files labelled `toddler` are picked up; remove it to keep the issue a draft; replace it with `adult` when a person must do it, and toddler never picks it; add `parallel-safe` if it can run beside other issues; `blocked` or `on-hold` holds it back. `toddler init`'s next steps for the files tracker say to label issues `toddler`, and the README `issues` row says files need the label too. No `doctor` row or run-time warning for unlabelled files.

## Acceptance criteria

- [ ] On the files tracker, an open issue labelled `toddler` (any case) is picked, and an open issue without it is not.
- [ ] An issue labelled both `toddler` and `adult` is never picked.
- [ ] An open unlabelled issue still holds back an issue that lists it in `blocked_by`.
- [ ] The files issue template starts with `labels: [toddler]` and carries the new note; a kit test checks both.
- [ ] `toddler init`'s next steps for the files tracker and the README `issues` row say files need the `toddler` label.
- [ ] Forge tracker behaviour is unchanged.
