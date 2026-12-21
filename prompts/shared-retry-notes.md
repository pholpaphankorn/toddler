## reviewer-committed
Your last review committed to the branch; the host reset it to {{head}}. Do not commit; report findings only.

## uncommitted-files
You left uncommitted files in the worktree. Commit them if they belong to the change, or delete them:
{{paths}}

## merge-fix-check
Your last merge fix round failed a host check: {{check}}. The host reset the branch to where the round began; try again.

## command-printed
{{what}} {{reason}}: {{command}}. Print less. The end of its output:
{{tail}}

## command-slow
{{what}} {{reason}}: {{command}}. Make it finish faster.

## stage-too-long
Your last run was stopped after {{limit}}. Finish in smaller steps: commit what works, and do less per run.

## switched-branch
Your last run switched branches. The host checked out `{{branch}}` again; stay on it.

## no-commits
{{message}}. Implement the issue and commit your work.

## formatter-failed
{{message}}
{{output}}

## verify-after-review
Host-required verification passed on this same head after implementation and failed after review, so the failing test is likely flaky or load- or environment-dependent. Make that test deterministic rather than changing the feature to suit it. Verify output: {{command}}
{{output}}

## verify-failed
Host-required verification failed: {{command}}
{{output}}

## review-unparsed
Your last review report could not be parsed: {{message}}. End your reply with exactly one <sandcastle-review>{"verdict":"approved"|"changes_requested","findings":[strings],"summary":string,"validation":string}</sandcastle-review> block; approved has no findings, changes_requested has at least one.

## review-head
Do not commit; report findings only.
