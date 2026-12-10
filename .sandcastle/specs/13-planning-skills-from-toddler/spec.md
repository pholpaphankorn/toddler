# Planning skills from toddler

## Problem Statement

The toddler block that `toddler setup` writes into a repo's AGENTS.md / CLAUDE.md names the to-spec and to-tickets skills (from github.com/mattpocock/skills), but toddler gives the planning agent no way to read them. The person planning has to install those skills themselves, and an agent without them can only follow the templates' short usage notes. toddler already bundles some of these skills in `vendor/skills`, but only links them into the sandbox's private home for toddler's own agents. The planning session on the host never sees them.

On the files tracker, toddler also picks every open issue file the moment it is written, so a person can't keep a draft issue or a person's ticket out of its way except with `adult` or `blocked`. On GitHub and GitLab, toddler already picks only issues labelled `toddler`.

## Solution

toddler bundles to-spec and to-tickets with its other vendored skills and adds `toddler skill <name>`, which prints a bundled skill's SKILL.md. The toddler block tells the planning agent: when you write a spec or break one into issues and the to-spec / to-tickets skill isn't already loaded, run `toddler skill to-spec` or `toddler skill to-tickets` and follow what it prints. The block still says the templates override every skill's tracker steps, so what gets printed is read through toddler's templates. A person who already has the skills installed and types `/to-spec` keeps using their own copy.

On the files tracker, toddler picks only open issue files labelled `toddler`, as it already does on the forge trackers. Every label is matched exactly as configured, case included, on every tracker. The issue template starts with that label, so planned issues are still picked by default; removing it keeps an issue a draft, and `adult` still means toddler never picks it.

## User Stories

1. As a person planning in a toddler repo without Matt Pocock's skills installed, I want my agent to follow to-spec and to-tickets anyway, so that my specs and issues have their shape and slicing.
2. As a person who has the skills installed, I want my own `/to-spec` to win, so that the agent doesn't load two copies.
3. As a teammate cloning the repo, I want the committed block to point to a command, not a path on someone else's machine, so that it works for me too.
4. As a toddler user, I want `toddler skill <name>` to print any bundled skill, so that I can read what toddler's agents are told.
5. As a person planning with the files tracker, I want toddler to pick only issue files labelled `toddler`, so that I can write a draft issue without toddler starting on it.
6. As a person on both kinds of tracker, I want the same label rule everywhere, so that I don't have to remember which tracker needs it.

## Implementation Decisions

- `vendor/skills.json` gains `to-spec` and `to-tickets` under mattpocock-skills (same v1.3.1 tag). `scripts/vendor-skills.sh` is re-run to pull them. The MIT LICENSE already sits in `vendor/skills/mattpocock-skills/`. No role lists them, so the sandbox doesn't get them.
- New command `toddler skill <name>`: prints the bundled skill's SKILL.md to stdout, for any vendored skill name, using the existing skill index (no allowlist). An unknown or missing name exits 1 and lists the bundled names. It runs before toddler looks for a repo root or config, like `smoke`, so it works in any folder. It prints SKILL.md only; to-spec and to-tickets need no other file.
- The usage line lists `skill <name>`.
- The toddler block (in `src/kit.ts`) gains one sentence right after the first one, before "These override…":
  "When you write a spec or break one into issues and the to-spec / to-tickets skill (github.com/mattpocock/skills) isn't already loaded, run `toddler skill to-spec` or `toddler skill to-tickets` and follow what it prints."
  The rest of the block is unchanged. wayfinder and triage stay named in its "any skill" list and are not bundled: wayfinder loads four other skills, and triage needs extra files, so printing SKILL.md alone would give half a skill.
- No install check in `setup` or `doctor`, and no install command in the block.
- The files tracker picks an open issue file only when its `labels` include the configured `issueLabel` (default `toddler`), `adultLabel` still wins over it, and `blockedLabels` still hold it back.
- Every label toddler checks (`issueLabel`, `parallelLabel`, `adultLabel`, `blockedLabels`) must match the configured value exactly, case included, on every tracker and in `doctor`'s `Spec children` row: with the default config, `Toddler` is not `toddler` and `Adult` is not `adult`. Today `adultLabel` and `blockedLabels` ignore case on every tracker; they become exact. If a forge's own label filter returns issues whose label differs in case, toddler drops them itself. Config values are not checked for case.
- An open issue file without the label still counts as a blocker for the issues that list it in `blocked_by`.
- The files issue template starts with `labels: [toddler]`, and its note says: only files labelled `toddler` are picked up; remove it to keep the issue a draft; replace it with `adult` when a person must do it, and toddler never picks it; add `parallel-safe` if it can run beside other issues; `blocked` or `on-hold` holds it back.
- `toddler init`'s next steps for the files tracker say to label issues `toddler`. The README `issues` row says files need the label too; that row is the only upgrade notice. No `doctor` row or run-time warning for unlabelled files.

## Testing Decisions

- `toddler skill to-spec` prints the bundled to-spec SKILL.md; an unknown name exits 1 and names the bundled skills. Prior art: `tests/skills.test.ts`, `tests/vendor-skills.test.ts`.
- The block that `setup` writes contains the `toddler skill to-spec` sentence and the repo URL. Prior art: `tests/kit.test.ts`.
- On the files tracker, a labelled open issue is picked, an unlabelled one isn't, and one labelled both `toddler` and `adult` isn't. The written issue template starts with `labels: [toddler]`. On every tracker, an issue labelled `Toddler` isn't picked, and one labelled `toddler` and `Adult` is. Prior art: the forge tests in `tests/`.

## Out of Scope

- Bundling wayfinder, triage, grilling, domain-modeling or any other planning skill.
- Detecting whether the user has the skills installed.

## Further Notes

Decided in grilling sessions on 2026-12-10; the `toddler` label for the files tracker was added to this spec in the second one. This repo's open issue files that toddler should build get the label in the same planning commit. This repo's own AGENTS.md block is refreshed by the next `toddler setup` after the block issue lands.
