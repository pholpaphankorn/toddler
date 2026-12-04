---
title: Runner, Landing and the CLI ask the Forge instead of reading config
labels: [parallel-safe]
blocked_by: []
parent: 11
status: closed
---
## Parent

[Improve codebase architecture](../spec.md)

## What to build

Runner, Landing and the CLI stop working out forge behaviour from `config.forge`. Instead the Forge answers.

The Forge gets an optional `request` field holding what its requests are called ("pull request" on GitHub, "merge request" on GitLab). NoneForge has none. Three things use it: deciding whether an approved job is finished and waiting on phol (and the end-of-run "Waiting on you" line), the once-per-run recheck of requests merged by hand, and whether the delivered SHA is recorded before a push. The request body takes its "pull"/"merge" wording from it.

The Forge also answers `hasRequest(branch)`: true when the branch has an open, merged or closed request, false on NoneForge. Picking candidates uses it in place of the poll with an empty SHA and base, so an issue whose request was closed by hand is still skipped. The private lookup that `deliver` uses keeps ignoring closed requests.

The Forge owns `toddler setup`'s sign-in (`gh`/`glab`, nothing on NoneForge) and the push-remote check at the start of a run (nothing on NoneForge), so `offline()` and the CLI's forge branches go. NoneForge stays a Forge. `autoMerge` stays in config.

The behaviour of a run, `toddler setup` and `toddler doctor` does not change.

## Acceptance criteria

- [ ] Runner, Landing and `main.ts` have no `config.forge` comparison, and `offline()` is gone.
- [ ] Tests: `hasRequest` counts a closed request on GitHub and on GitLab; NoneForge has no `request` and `hasRequest` is false; `request.name` is "pull request" on GitHub and "merge request" on GitLab.
- [ ] The workflow fixture's fake forge decides "none" or not once, when it is built: it gets `request` and a `hasRequest` driven by its delivered set, and its methods no longer check `overrides.forge`.
- [ ] An issue whose request was closed by hand is still not picked, with a test.
- [ ] The full test suite passes.
