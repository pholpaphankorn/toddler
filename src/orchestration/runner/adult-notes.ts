// Owns when the timing history notes adult issues: opened, claimed and closed, once each. Leaves the notes themselves to timing/ and reading the issues to the tracker.
import type { Config } from "../../domain/config/index.ts";
import type { Issue } from "../../domain/issues/index.ts";
import {
  AdultLog,
  homeSessions,
  type Timing,
} from "../../domain/timing/index.ts";
import { trackerFacts, type Tracker } from "../../adapters/tracker/index.ts";
import type { Clock } from "../scheduler/index.ts";

const EVERY_MS = 5 * 60_000;

export interface AdultNotes {
  // Made on the first note.
  log?: AdultLog;
  // When the issues were last read for notes.
  readAt?: number;
}

export interface AdultNotesDeps {
  root: string;
  config: Pick<Config, "adultLabel" | "issues" | "readSessions">;
  clock: Clock;
  tracker: Tracker;
  timing?: Timing;
  notes: AdultNotes;
  git(args: string[]): Promise<string>;
  baseBranch(): string;
}

// An adult issue is a person's work: opened, claimed and closed are noted once each.
// Limit: on a forge "closed" means it left the open adult list, so removing the adult label also logs it.
export async function noteAdults(
  deps: AdultNotesDeps,
  issues: Issue[],
): Promise<void> {
  const { timing, notes, config, clock, tracker } = deps;
  if (!timing) return;
  const log = (notes.log ??= new AdultLog({
    timing,
    root: deps.root,
    git: (args) => deps.git(args),
    branch: (number) => tracker.branch(number),
    sessions: config.readSessions ? homeSessions() : undefined,
    now: () => clock.now(),
  }));
  try {
    const files = !trackerFacts[config.issues].onForge;
    // A forge answers with real times, and the files tracker reads git for them: not more than every five minutes.
    if (notes.readAt !== undefined && clock.now() - notes.readAt < EVERY_MS)
      return;
    notes.readAt = clock.now();
    const history = await tracker.adultHistory(config.adultLabel, (number) =>
      log.recorded(number),
    );
    // Without any history the open list stands in; files issues are never read from it.
    if (!files || history)
      await log.note(issues, config.adultLabel, deps.baseBranch(), history);
  } catch (error) {
    console.error(`[timing] adult issues: ${(error as Error).message}`);
  }
}
