# Landing options

## Problem Statement

On GitHub and GitLab, every approved issue reaches the base branch through a request. toddler opens the request, enables auto-merge, and the forge merges it once its checks pass. A project that does not want a request has no way to say so. The only other setting, turning auto-merge off, does not remove the request: it parks the issue as approved until phol merges the request by hand.

The request also merges with whatever method the forge picks for the signed-in user. toddler does not let a project choose merge, squash or rebase.

The config has three landing-related switches: `forge`, `issues` and `autoMerge`. None of them says whether a request is opened. A combination that opens no request has no name, so config loading cannot check it and `doctor` cannot show it.

## Solution

Two changes, each its own issue:

1. **A landing setting that can push straight to the base.** On GitHub and GitLab, an approved issue's verified commit is pushed to the base branch with no request. Each issue keeps its own local branch and worktree, as it does today. Conflicts with the base still go through the host merge and the merge fix rounds. A base that refuses the push is needs attention. One table lists the valid combinations of forge, issues and the landing setting; config loading and `doctor` both check it.
2. **A merge method for requests.** The project chooses merge, squash or rebase for the requests toddler merges. The setting does not apply to a push, which lands the verified commits as they are.

## Answers to phol's questions

**Does toddler support committing to the base branch directly?** Not as a mode today. Each issue works on its own branch in its own worktree and lands through a request. With the forge set to none, the approved branch is fast-forwarded into the base branch, so the base receives the commits directly and nothing is opened. The first issue adds the same direct landing for a remote forge. Sandcastle's `head` strategy, where the agent commits on the checked-out branch, is installed with the library but toddler does not use it: parallel issues would share one checkout and move each other's verified commits under them. It is out of scope.

**Is resolving a conflict needed, or will there be none?** Conflicts can still happen. Two issues can change the same lines, and the base can move while an issue waits. Before landing, the host merges the base into the issue's branch. When that merge is clean and `verify` passes, no agent is needed. When it conflicts, a merge fix round starts: an agent resolves the conflict, review looks only at what changed since the last approval, and the issue rejoins the landing queue. The direct push removes the request, not the merge, so both landing modes handle conflicts the same way.

**Can the merge be configured, as rebase or squash?** Requests can, through the merge method setting. A push cannot be squashed or rebased without rewriting commits that `verify` has already checked against the exact SHA, so the setting does not apply to it.

**Should the branch be deleted after merging?** toddler already deletes the issue's remote branch after it lands, and its local branch when cleanup runs. Whether that stays fixed or becomes a setting is the captain's choice on the card in Further Notes.

## User Stories

1. As phol, I want an approved issue to land on the base branch with no request, so that a solo project does not wait on a request to merge.
2. As phol, I want invalid landing combinations refused when config loads, so that I learn of a bad setting before a run starts.
3. As phol, I want an issue landed by push to keep its own branch and worktree until cleanup, so that I can inspect it like any other issue.
4. As phol, I want a conflict with the base to go through the same merge fix round in both landing modes, so that there is one conflict path to understand.
5. As phol, I want a base that refuses the push to need attention, so that toddler never works around a branch rule.
6. As phol, I want to choose merge, squash or rebase for requests, so that the project's history reads the way I want.
7. As phol, I want `doctor` to show the landing mode and the refusals for bad combinations, so that I can check my setup in one place.

## Implementation Decisions

- **The landing setting.** One setting, `landing`, with three values. `request` opens a request and enables auto-merge; it replaces `autoMerge: true`. `hold` opens a request and leaves the merge to phol; it replaces `autoMerge: false`. `push` pushes the verified commit to the base branch with no request. Its default is `request`, so an existing config lands as it does today. This shape is the proposal the captain is answering on the card in Further Notes; the issues follow the answer.
- **Migration.** A config that sets only `autoMerge` still loads: `true` reads as `request` and `false` as `hold`. A config that sets both is refused. `doctor` names the replacement. The old key is removed after one version.
- **The push path.** A push uses the landing path that already exists: when the base has moved, the host merges it into the issue's branch; `verify` runs with no agent; the exact verified SHA is pushed. The push is a plain push with no force and no lease. A rejection by the base is a refusal, and it becomes needs attention with the forge's words. It is never retried, and never worked around with a rebase. A push that finds the base moved starts the host merge again.
- **What a push skips.** A push is done once the base accepts it. The forge's checks then run on the base, and toddler does not wait for them. `request` waits for its checks to pass before it merges, as it does today. The landing spec records this as a difference, and the card in Further Notes asks the captain to weigh it.
- **Combinations.** One table is the single source for the valid combinations of `forge`, `issues` and `landing`. Config loading and `doctor` both read it, so a refused combination gets the same message in both.
- **Merge method.** A `mergeMethod` setting takes `merge`, `squash` or `rebase`. When it is absent, the forge's default for the signed-in user applies, which is today's behaviour. It applies to the requests toddler merges (`request`). It does not apply to `hold`, where phol merges by hand, or to `push`. On GitHub the method is passed when auto-merge is enabled and when the merge is made directly. On GitLab, squash is a flag on the merge call; rebase needs its own call, and the issue checks that call's behaviour on a real project before it is built.
- **Doctor.** The forge row shows the landing mode. A chosen method the repository does not allow is refused. `doctor` does not read the base's branch protection: a refused push is handled when it happens, as needs attention.
- **Unchanged.** Forge-none landing stays the local fast-forward. The forge's own merge queue and merge trains stay out of scope, as spec 8 decided. Each issue's pushed commit is still the exact SHA that `verify` checked.

## Testing Decisions

- **Landing with a push.** Real temporary git repositories: a bare remote whose base branch refuses pushes for one case, a base that moves during a run, and a conflicting base for the merge fix round. The forge is faked only for its request calls, as spec 8 decided. Prior art: the landing tests and their shared repository fixture.
- **Config combinations.** A table test over every combination of `forge`, `issues`, `landing` and the old `autoMerge`, asserting each valid combination loads and each refused one gives its message. Prior art: the forge config tests.
- **Doctor.** One test per landing mode for the forge row, and one for each refusal, reading the same table as config loading.
- **Merge method.** Table-driven tests of the GitHub and GitLab request adapters with raw JSON responses, covering each method and an unsupported one. Prior art: the GitHub and GitLab forge tests.
- **Ordering.** A test that a conflicting base goes through the merge fix round in both `request` and `push`, with the same round count.

## Out of Scope

- Sandcastle's `head` strategy, where an agent commits on the checked-out branch.
- Waiting for the base's checks after a push.
- Reading the base's branch protection in `doctor`.
- Force pushes, leases and rebase-then-push as landing paths.
- A merge method per issue or per role.
- Changing the review or merge fix round limits.
- The forge's own merge queue and merge trains.

## Further Notes

- Spec 15 (readable layout, issues 200 to 229) comes first. Issue 230 lists 229 in `blocked_by`, so no landing issue starts before the layout is in place.
- The captain is answering three questions on the card "Choose how approved issues land: setting shape, merge method and branch deletion". The first answer sets the shape of the landing setting above; the second sets whether the merge method exists; the third sets whether branch deletion becomes a setting. The issues are written to match the proposal, and are revised if the answers differ.
- Issues 232 to 239 are reserved for this spec.
- Vocabulary: [GLOSSARY.md](../../../GLOSSARY.md) (**Landing**, **Request**, **Host merge**, **Merge fix round**, **Needs attention**).
- Prior decisions still hold: [spec 8](../8-landing/spec.md), in particular that a forge's `deliver` pushes the exact SHA and never reports an issue landed until the forge confirms it.
