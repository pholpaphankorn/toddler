# Privacy charter

Used by the security role's threat model. The source of truth is `src/security/charter.ts`; this page mirrors it.

| Data class                      | Source                                                                                          | Storage                                                                         | Retention                                           | Purpose                              | Sent to a model provider / leaves the Mac                                     |
| ------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------- |
| Issue text                      | Tracker issues and comments                                                                     | Tracker, and prompts built per stage                                            | Until a person deletes the issue                    | Tell an agent what to build          | Yes, in agent prompts                                                         |
| Logs                            | Sandbox runs, verify output                                                                     | Run logs on the Mac, private details masked                                     | Until a person deletes them                         | Diagnose failures, feed later stages | Yes, excerpts in later prompts                                                |
| Timing history                  | Host clock stage durations                                                                      | `.sandcastle/logs/timing.jsonl`; its path is listed in a machine-wide registry  | Until a person deletes the file                     | Time estimates, scheduling           | No provider; other projects on this Mac read it through the registry          |
| Claude/Codex session timestamps | Local Claude/Codex session files, read in place only when `readSessions` is on (off by default) | Raw files not copied; derived active minutes in `.sandcastle/logs/timing.jsonl` | Derived minutes until a person deletes timing.jsonl | Measure active person-time per issue | No provider; other projects on this Mac read the minutes through the registry |

## Unpublished vulnerability details

Excluded from model input. They are kept only in the gitignored `.sandcastle/security/private.jsonl` until a person clears it. They may reach a provider only if this charter says so for that use and a person has approved it; today the charter allows no such use.

## Review

The weekly threat-model session compares actual data flows with this charter and reports any mismatch by data class, never by value. A class with no approved disclosure rule is not sent to a provider.
