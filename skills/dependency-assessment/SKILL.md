---
name: dependency-assessment
description: Judge which issues depend on each other and which can run in parallel. Use when filling dependencies and parallelSafe in a plan.
---

# Dependency and parallelism assessment

- An issue depends on another when it needs code, a type or a decision the other adds. Cite the shared file or symbol in the reason.
- Mark `parallelSafe` true only when the issue shares no files or modules with any issue that could run at the same time.
- Treat a doubt as a dependency, not as parallel-safe.
- Dependencies must not form a cycle.
