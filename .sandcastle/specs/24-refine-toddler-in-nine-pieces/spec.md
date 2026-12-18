# Refine toddler in nine behaviour-neutral pieces

## Problem Statement

Toddler has grown past the layout its specs 11 and 15 gave it. Specs 16 to 23 were built into the run loop, so the largest class in the code is now about 2,480 lines, and the source has grown from about 13,000 to about 22,900 lines since the layout was set. A third of the source files (34 of 133) have no row in the architecture map, and the map's layer rule is broken by imports that point up into orchestration. Changing one part of the system means reading the run loop, and the test fixture reaches into the run loop's shape, so tests are hard to follow and easy to break.

## Solution

Refine the whole system in nine pieces. Each piece leaves toddler behaving exactly as it does now, and leaves one named thing easier to read or change. The written rules that govern the layout are kept by the build itself, so drift is caught by a test rather than by a reader.

## User Stories

1. As a maintainer, I want every source file to have a row in the architecture map and a purpose line, so that I can find what a file owns without reading its code.
2. As a maintainer, I want a test to fail when a lower layer imports an orchestration file, so that the layers stay as the map says.
3. As a maintainer, I want the test fixture to take its fakes as inputs, so that a test sets up its world without reaching into the run loop.
4. As a maintainer, I want each finder role in one file behind one contract, so that adding a role means adding one file.
5. As a maintainer, I want the run loop to read from top to bottom, so that one pass through it explains a run.
6. As a maintainer, I want the tracker to have one method per operation, so that callers stop checking for optional members.
7. As a maintainer, I want each forge job in its own file, so that GitHub and GitLab stop repeating the same flows.
8. As a maintainer, I want timing code in one folder and whole-flow tests in one folder, so that a test sits beside the code it covers.
9. As a person who runs toddler, I want every command, log line, exit code, default and saved state name to stay as it is, so that nothing I rely on changes.

## Implementation Decisions

The build runs as nine pieces in this order. Each piece is one pull request, built by Infinitary's crewmates; each crewmate checks its piece on the host before its merge card.

1. **The written rules are kept by the build.** Complete the architecture map and test it. Give every source file a purpose line and test it. Make the map's layer column true: Entry and Orchestration call down, and the leaf layers (Domain, Adapters, Infrastructure) never import an Entry or Orchestration file. Fix the imports that pointed up, and test the direction. Add a Code layout section to the project's agent instructions, outside toddler's own marked block. Add the type check to the project's verify command, make test repositories set their own commit identity, and give each test a time limit. Write this spec.
2. **Tests set up the world from outside.** The test fixture takes its fakes as inputs and hands them back. One shared fake exists per seam. The test files that reach into the run loop's shape move over with no assertion changed. Tests that cannot fail are repaired and shown failing once.
3. **A finder role is one file behind one contract.** The three finder sessions in the run loop become one finder module with one session frame, one host gate and one registry, in today's order. Saved state names stay the same.
4. **The planning gate has its own door.** The planning gate's steps move beside the rest of the planning code, and the read-only provider becomes a fact its adapter states.
5. **Provider and forge facts live in their adapters.** The provider adapter interface that specs 11 and 15 describe is declared. Comparisons on provider and forge names move behind the adapters.
6. **The run loop reads top to bottom.** The loop's functions take what they use. The stage call under a reservation becomes its own file, the idle decision becomes one pure tested function, and the command-line run file splits into shared wiring, the plan command and the run command.
7. **The tracker has one method for each operation.** Optional members go. Each method returns how it landed. The two types named Finding get two names. The local files tracker splits by job.
8. **Each forge job has its own file.** The GitHub and GitLab forges each split into forge, tracker and setup with its doctor check. Identical flows are written once.
9. **Timing gets its folder, and tests sit beside their modules.** The timing files move into one folder, as spec 18 says. Whole-flow tests move to one folder, as spec 15 says. The workflow test file splits where specs 11 and 15 send its groups. Two workflow tests that repeat landing tests title for title are removed, each only after its landing twin is shown to fail on the same break.

Rules for every piece: first prove that the tests cover what the piece moves, and add tests until they do. Update every caller and remove the old path in the same change. Change no command, log line, exit code, default or saved state name, and no assertion the plan does not name. A result that is not simpler to read does not ship. Before its merge card, each piece runs the format check, the type check, the full test suite and the overnight smoke script on the host, outside any sandbox. A new decision that conflicts with a spec goes to the captain on a card.

### Decisions recorded from the captain's answers

- **Layout rules (layout_rules).** Test every rule. File size stays a review guideline; no size ceiling is added, so the build never fails on a file's length.
- **HostError (host_error).** HostError moves out of the stage's error module into a small file below the forge and the stage. This overrides specs 11 and 15, which placed it in the stage module.
- **Builder.** Infinitary's crewmates build the nine pieces for this plan. This choice applies to this plan only; it sets no lasting preference for toddler's own work.
- **Careful review.** Pieces 3 and 6 get a careful review, because they rewrite the code that runs agent sessions.

### Decision made within the map's rule (no spec conflict)

Specs 11 and 15 describe the layers as the command line calling the runner, the runner calling landing, stage, forge, quota and providers, and those calling the leaf modules. The map's text said a file may use its own layer or those below it, but 43 imports in the code cross the leaf layers in both directions. The map now states the rule the code and specs describe: Entry and Orchestration are the top, and the leaves may use one another but never import up. Three files that use the run's scheduler or fill rules are orchestration files, so they are classed as such: the session cap, the plan estimates and the timing simulation.

## Testing Decisions

- The architecture tests live in one folder and check the map: every source file has exactly one row, every row names a file that exists, every layer is one of the five, every source file starts with a purpose line, and a leaf file never imports an Entry or Orchestration file. A placement check requires every test folder under tests/ to name a folder under src/, with flows, fixtures and arch as the exceptions. Each check has a fixture that shows it fails on a bad tree.
- The import rule test (outside code imports only each folder's index) stays as it was and shares its file reader with the layout tests.
- Test repositories are not given an identity from the shell. A preloaded file clears the commit identity variables before any test runs, so a repository's own git configuration names its commits.
- Each test has a 60-second limit, set on the test command.
- Prior art: the existing import-rule test and its fixture.

## Out of Scope

- The error model, configuration restructuring, stricter configuration validation, regrouping of other root files, and seatbelt tests in continuous integration. These were left out of the nine pieces.
- Renaming the `phol` text in a landing hold reason. That is product text and changing it changes behaviour.
- The refactoring loop in this repository's configuration (a suggestion only).
- Removing toddler's unknown top-level configuration keys, which would change behaviour.

## Further Notes

- Piece 1 is the piece built first, by the change that writes this spec. Pieces 2 to 9 follow in order, each after the piece before it is merged.
- The architecture map is the record of the layout. Each later piece updates the rows for the files it moves.
- Counts on the base commit: 133 source files (22,946 lines), 122 test files (32,840 lines, plus 7 helpers), 34 source files with no map row, and a run loop file of 2,483 lines. The base test run had 1,154 tests: 1,145 passing and 9 skipped on macOS.
- This spec has no issue files, so toddler picks nothing up from it.
