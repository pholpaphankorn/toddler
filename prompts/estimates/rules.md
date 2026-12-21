## score
Return JSON in a <toddler-score> block: {"similar":[{"issue":number,"score":0 to 10}],"taskType":"feature|fix|refactor|test|docs|chore|research","complexity":1 to 5,"expectedFiles":number,"expectedLines":number,"openQuestions":number,"riskyAreas":[string]}. Return {{count}} distinct similar issues.
{{data}}

## analogs
Return JSON only: [{"url":"https://github.com/owner/repo/pull/number","why":"similarity","files":number,"added":number,"removed":number,"hours":number}]. Issue: {{issue}}
