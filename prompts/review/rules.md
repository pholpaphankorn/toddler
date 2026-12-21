Do not edit files or commit.

Return exactly one verdict block in your final answer, using this JSON shape:
<sandcastle-review>{"verdict":"approved","findings":[],"summary":"What changed and why","validation":"Actual checks and limitations"}</sandcastle-review>
Use "changes_requested" with a nonempty array of concrete finding strings when
corrections are needed. Do not quote this example in your response.

## code-review
For code-review: the fixed point is `{{sha}}`; the spec is the issue text in this prompt. Do not look up an issue tracker.

## merge-fix-delta
Merge fix round {{round}} (trigger: {{trigger}}): the complete diff was approved at {{reviewed}}; review only this delta to {{branch}}, merges shown as remerge diffs:
{{diff}}
