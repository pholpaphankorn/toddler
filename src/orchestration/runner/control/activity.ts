// Owns the record of what the run has going: the issues working, the ones landing, a running finder and the count of work that ended. Leaves starting and ending work to issues/ and the finders.
import type { Issue } from "../../../domain/issues/index.ts";

// Each begin notes work that starts and answers what to call once it ends. That call frees its place and counts the end in one step.
export interface Activity {
  // Agent work on an issue, which holds a slot.
  beginWork(issue: Issue): () => void;
  // Landing is host work and takes no slot.
  beginLanding(number: number): () => void;
  // A finder session on its own branch; one runs at a time.
  beginFinding(branch: string): () => void;
  readonly working: readonly Issue[];
  readonly landing: readonly number[];
  readonly finding: boolean;
  // The running finder's branch, whose worktree is in use.
  readonly findingBranch: string | undefined;
  // How many are working or landing, a running finder included.
  readonly busy: number;
  // How much work ended this run. An end after a pass began reading makes that pass's view of the backlog old.
  readonly ended: number;
  // Whether this issue is working or landing.
  isBusy(number: number): boolean;
}

export function createActivity(): Activity {
  const working = new Map<number, Issue>();
  const landing = new Set<number>();
  let findingBranch: string | undefined;
  let ended = 0;
  return {
    beginWork(issue) {
      working.set(issue.number, issue);
      return () => {
        working.delete(issue.number);
        ended++;
      };
    },
    beginLanding(number) {
      landing.add(number);
      return () => {
        landing.delete(number);
        ended++;
      };
    },
    beginFinding(branch) {
      findingBranch = branch;
      return () => {
        findingBranch = undefined;
        ended++;
      };
    },
    get working() {
      return [...working.values()];
    },
    get landing() {
      return [...landing];
    },
    get finding() {
      return findingBranch !== undefined;
    },
    get findingBranch() {
      return findingBranch;
    },
    get busy() {
      return (
        working.size + landing.size + (findingBranch === undefined ? 0 : 1)
      );
    },
    get ended() {
      return ended;
    },
    isBusy: (number) => working.has(number) || landing.has(number),
  };
}
