---
name: dependency-assessment
description: Judge which issues depend on each other and which can run in parallel. Use when filling dependencies, parallelSafe and parallelBasis in a plan.
---

# Dependency and parallelism assessment

- An issue depends on another when it needs code, a type or a decision the other adds. Cite the shared file or symbol in the reason.
- Mark `parallelSafe` true only with a `parallelBasis` giving conflict evidence: no shared state, contract, schema, configuration, fixtures or tests with any issue that could run at the same time. Different file names or paths are not evidence; changes in different files can still conflict.
- Never mark an issue parallel-safe beside its own blockers or prerequisites.
- Treat a doubt as a dependency, not as parallel-safe.
- Dependencies must not form a cycle.
