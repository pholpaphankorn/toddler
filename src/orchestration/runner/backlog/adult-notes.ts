// Owns when the timing history notes adult issues: opened, claimed and closed, once each. Leaves the notes themselves to timing/ and reading the issues to the tracker.
import { trackerFacts } from "../../../adapters/tracker/index.ts";
import type { Issue } from "../../../domain/issues/index.ts";
import { AdultLog, homeSessions } from "../../../domain/timing/index.ts";
import type { Outage } from "../outage/index.ts";
import type { Project } from "../project/index.ts";
import type { Beginning } from "./index.ts";

const EVERY_MS = 5 * 60_000;

// An adult issue is a person's work: opened, claimed and closed are noted once each.
// Limit: on a forge "closed" means it left the open adult list, so removing the adult label also logs it.
export function createAdultNotes({
  project: { root, config, clock, timing, git },
  outage: { tracker },
  beginning,
}: {
  project: Project;
  outage: Outage;
  beginning: Beginning;
}) {
  // Made on the first note.
  let log: AdultLog | undefined;
  // When the issues were last read for notes.
  let readAt: number | undefined;

  return async (issues: Issue[]): Promise<void> => {
    if (!timing) return;
    const notes = (log ??= new AdultLog({
      timing,
      root,
      git: (args) => git(args),
      branch: (number) => tracker.branch(number),
      sessions: config.readSessions ? homeSessions() : undefined,
      now: () => clock.now(),
    }));
    try {
      const files = !trackerFacts[config.issues].onForge;
      // A forge answers with real times, and the files tracker reads git for them: not more than every five minutes.
      if (readAt !== undefined && clock.now() - readAt < EVERY_MS) return;
      readAt = clock.now();
      const history = await tracker.adultHistory(config.adultLabel, (number) =>
        notes.recorded(number),
      );
      // Without any history the open list stands in; files issues are never read from it.
      if (!files || history)
        await notes.note(issues, config.adultLabel, beginning.branch, history);
    } catch (error) {
      console.error(`[timing] adult issues: ${(error as Error).message}`);
    }
  };
}
