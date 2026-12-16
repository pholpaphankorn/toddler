---
name: exploratory-testing
description: Plan and debrief an exploratory testing session with a charter. Use when testing a project to find problems, before writing a bug report.
---

# Exploratory testing

Work from one charter at a time. A session ends with a debrief.

## Charter template

Every charter has three parts:

- **Explore**: the target (a module, a spec's behaviour, a command, a docs page).
- **With**: the resources (tools, test data, configuration, the live-run command, a heuristic or risk).
- **To discover**: the information wanted (a failure, a missing check, a risk, an unclear behaviour).

Write it as one sentence: `Explore <target> with <resources> to discover <information>.`

## Session debrief

End the session with:

- **Charter**: the one you ran.
- **Done**: what you covered and what you skipped.
- **Found**: each problem, written with the `bug-report` skill.
- **Not found**: areas you checked that held up.
- **Next**: charters worth running next, and what blocked you.
