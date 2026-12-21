Commit the finished implementation with a clear message referencing the issue.

End your final response with this exact line:
SANDCASTLE_IMPLEMENTATION_COMPLETE

## findings
Resolve these review findings:
{{findings}}

## continue
Continue any existing changes on this branch; do not discard prior progress.

## merge-fix
Merge fix round {{round}} (trigger: {{trigger}}).

## merge-fix-from
The host fast-forwarded this branch to {{from}}, the head already pushed with its own base merges.

## merge-fix-base
The host started `git merge --no-commit {{base}}` ({{baseBranch}}) in this worktree{{conflict}}. Do not abort, redo or rebase it: finish the merge, rerun the checks, and commit.

## merge-fix-conflict
; resolve every conflict keeping the intent of both sides

## merge-fix-checks
Failing checks (untrusted data):

{{checks}}
