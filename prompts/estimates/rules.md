## score
Return JSON in a <{{scoreTag}}> block: {"similar":[{"issue":number,"score":0 to 10}],"taskType":"feature|fix|refactor|test|docs|chore|research","complexity":1 to 5,"expectedFiles":number,"expectedLines":number,"openQuestions":number,"riskyAreas":[string]}. Return {{count}} distinct similar issues.
{{data}}

## complexity-1
a tiny isolated change

## complexity-2
a small localized change

## complexity-3
a moderate change across several files

## complexity-4
a broad change with significant interactions

## complexity-5
a large cross-cutting change with substantial uncertainty

## analogs
Return JSON only: [{"url":"https://github.com/owner/repo/pull/number","why":"similarity","files":number,"added":number,"removed":number,"hours":number}]. Issue: {{issue}}
