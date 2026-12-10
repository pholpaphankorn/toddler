---
title: Only issues labelled toddler, in any case, are picked on every tracker
labels: [toddler]
blocked_by: []
parent: 13
status: open
---
## Parent

[Planning skills from toddler](../spec.md)

## What to build

On the files tracker, toddler picks an open issue file only when its `labels` include the configured issue label (default `toddler`), matched without regard to case. GitHub and GitLab issues already need the label. An unlabelled open file is a draft: toddler doesn't pick it, but it still counts as a blocker for issues that list it. `adult` still wins over `toddler`, and `blocked` / `on-hold` still hold an issue back.

GitHub and GitLab ignore the label's case too: an open issue labelled `Toddler` is picked, and `doctor`'s `Spec children` row doesn't report it as missing the label. Today GitLab and that row need the exact case. Check whether each forge's own label filter ignores case rather than assuming it.

The files issue template that `setup` writes starts with `labels: [toddler]`, and its note says: only files labelled `toddler` are picked up; remove it to keep the issue a draft; replace it with `adult` when a person must do it, and toddler never picks it; add `parallel-safe` if it can run beside other issues; `blocked` or `on-hold` holds it back. `toddler init`'s next steps for the files tracker say to label issues `toddler`, and the README `issues` row says files need the label too. No `doctor` row or run-time warning for unlabelled files.

## Acceptance criteria

- [ ] On the files tracker, an open issue labelled `toddler` (any case) is picked, and an open issue without it is not.
- [ ] An issue labelled both `toddler` and `adult` is never picked.
- [ ] An open unlabelled issue still holds back an issue that lists it in `blocked_by`.
- [ ] The files issue template starts with `labels: [toddler]` and carries the new note; a kit test checks both.
- [ ] `toddler init`'s next steps for the files tracker and the README `issues` row say files need the `toddler` label.
- [ ] On GitHub and GitLab, an open issue labelled `Toddler` is picked, and `doctor`'s `Spec children` row doesn't list it as missing the label.
- [ ] Forge tests cover the mixed-case label.
