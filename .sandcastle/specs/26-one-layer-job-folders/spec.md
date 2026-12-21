# One layer per job folder, then layer folders

## Problem Statement

The architecture map gives every source file one of five layers: Entry, Orchestration, Domain, Adapters and Infrastructure. The folder tree does not show them. Nine of the twenty-three folders under `src/` hold files from two or more layers, so a reader who opens a folder cannot tell which layer it belongs to, and the layer rule the map states cannot be read off the tree. Spec 25 grouped the folders by job, which made each folder one part of toddler, but it left the layers as labels only.

The captain asked whether the job folders can be grouped under five layer folders, one per layer, with each job folder inside the layer it serves, as the C4 component diagram of the run groups them.

## Solution

Build it in two changes, in this order.

1. **One layer per folder.** Every folder holds files of one layer. Eighteen files whose folder's other files serve another layer change their label. Eleven files move into five new job folders of their own layer, which hold the files the diagram names: run, terminal, finding gate, outcome and estimates. The finder folder is renamed to match the diagram's Finders box. The architecture test fails on a folder that mixes layers and on an Orchestration file that imports an Entry file.
2. **Layer parent folders.** `src/` holds the entry file and five layer folders. Each job folder moves under the layer folder that carries its label. The architecture test checks each file's layer from its path. Tests follow their modules.

Behaviour does not change in either change: no command, flag, log line, exit code, default, saved state name or exported name changes.

## User Stories

1. As a contributor opening a folder under `src/`, I want every file in it to belong to one layer, so that I can tell what kind of code the folder holds.
2. As a contributor reading the architecture map, I want its Layer column to match the folder each file sits in, so that the map and the tree say the same thing.
3. As a contributor, I want the test suite to fail when a folder mixes layers, so that a new file cannot quietly break the layout.
4. As a contributor, I want the test suite to fail when an Orchestration file imports an Entry file, so that the command line stays at the top of the layers.
5. As a contributor looking for the run session, the terminal notice, the outcome, the estimates or the finding gate, I want each to have its own folder, so that I can find it by its job.
6. As a contributor opening `src/` after change two, I want to see five layer folders and nothing else beside the entry file, so that I can see the layers without reading the map.

## Implementation Decisions

- **Decisions the captain made on the plan for this spec.** The captain chose layer folders: five layer folders, with job folders inside that each sit wholly in one layer. The captain approved the plan built in two changes. The second change carries a careful review.
- **This spec overrides four earlier decisions.**
  - Spec 15's tree is kept only where it still holds. Its job folders keep their names, but they now sit under the layer folders in change two.
  - Spec 18's single timing folder is overridden. The estimates a run records and the plan's estimates leave the timing folder for their own folder, because they need a run's stage or scheduler, which the timing folder may not import.
  - Spec 24's ninth piece, which put all timing code in one folder, is overridden in the same way. The timing folder keeps the history, the estimators and their checks, and holds only Domain code.
  - Spec 25's folders-by-job decision is overridden. Folders still group by job, but each job folder now sits in one layer folder, and layer folders are no longer labels only.
- **Relabelling and moving.** A file keeps its folder and takes that folder's layer when only its folder uses it. A file moves out when the diagram or another layer owns it. Eighteen files change their label under this rule. Eleven files move into the five new job folders.
- **Job folder names.** A job folder takes the name of its box in the diagram where one fits, such as `run/` and `finders/`. Otherwise it takes its job's name, such as `outcome/`, `estimates/` and `terminal/`.
- **Import rule.** Code outside a folder imports only that folder's front file. Entry files may import any layer. Orchestration files may import any layer but Entry. The three leaf layers (Domain, Adapters, Infrastructure) may use one another but never Entry or Orchestration.
- **Fronts.** A new job folder with more than one file has a front file that re-exports what outside code needs. The front file names only what the folder owns. No file or re-export remains at an old path.
- **Known limits kept.** Two folder cycles remain. Adapters stays below Domain in the order of the layers, so some imports still point up the order. The Issue pipeline stays in the runner folder, because it shares the runner's prompts and stage call.
- **Change two keeps the runtime paths honest.** Files that locate bundled skills, scripts, prompts or the package file by a relative URL move with their folders. Each such URL changes by the same number of levels its file moves, and a test checks that every such URL names an existing file.

## Testing Decisions

- **Architecture tests** are the guardrails. They read the architecture map and the source tree, and they fail on a mixed folder, an Orchestration file importing an Entry file, a leaf importing an Entry or Orchestration file, a missing row, a missing purpose line, or an import into a folder's internal file. Each has a test on a throwaway tree that shows it can fail.
- **Behaviour is checked by the existing suite.** The full test suite, the overnight smoke check and the command-line help output must match the output on the base before the change. Type checking catches broken imports. Module loading order is checked by the existing test that loads every source module alone, and by the overnight smoke check.
- **Tests move with their modules.** A test for a moved file moves to the test folder that matches the file's new folder. Tests stay in the same folder otherwise. Helpers stay in the tests root.
- **Prior art.** `tests/arch/layout.test.ts` already checks rows, purpose lines and leaf imports; `tests/arch/imports.test.ts` checks the index rule; `tests/arch/placement.test.ts` checks that test folders name source folders.

## Out of Scope

- Breaking the two folder cycles (findings-jobs in Domain, providers-sandbox across Adapters and Infrastructure).
- Ordering Adapters above Domain. That would leave about twelve upward imports that need code changes.
- Giving the Issue pipeline its own folder.
- Changing any command, flag, log line, exit code, default, saved state name or exported name.
- Renaming or rewriting existing specs; spec 26 overrides the four decisions above without editing them.

## Further Notes

- Change one is built as one pull request. Change two follows after it merges, as a separate pull request, and carries the careful review.
- The plan's ask to move tests from a `tests/finder/` folder does not apply: no such folder exists. The finder role tests are in `tests/runner/` and stay there, because they test the run loop's use of the finders.
- Spec 26 is new. It does not revise merged spec 25.
