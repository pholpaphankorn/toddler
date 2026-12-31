// Owns the record of what the run has going: the issues working, the ones landing and the count of work that ended. Leaves starting and ending work to implement-review.ts, and the finder's own slot to finders/.
import type { Provider } from "../../domain/config/index.ts";
import type { Issue } from "../../domain/issues/index.ts";

export interface Slots {
  // Agent work holds a slot; landing is host work and takes none.
  working: Map<number, { issue: Issue; provider: Provider }>;
  // Issues in landing right now, so they are neither started again nor counted as idle.
  landing: Set<number>;
  // Counts each session or landing that ended, in the step that frees it: an end after a pass began reading makes that pass's view of the backlog old.
  workEnded: number;
}

export const createSlots = (): Slots => ({
  working: new Map(),
  landing: new Set(),
  workEnded: 0,
});

// Issues working or landing, and a running finder.
export const busyCount = (slots: Slots, finderBusy: boolean): number =>
  slots.working.size + slots.landing.size + (finderBusy ? 1 : 0);
