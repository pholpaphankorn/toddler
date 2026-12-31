// Owns removing the week-old leftovers no live run holds and the report of what went. Leaves finding and deleting them to infrastructure/sandbox/ and when to do it to disk.ts and index.ts.
import {
  cleanLeftovers,
  findLeftovers,
  heldBy,
  liveCwds,
  type CleanupReport,
} from "../../../infrastructure/sandbox/index.ts";
import type { Activity } from "../control/index.ts";
import type { Project } from "../project/index.ts";

export interface LeftoversInputs {
  // Off unless set; only `toddler run` turns it on.
  cleanLeftovers?: boolean;
  // Stands in for the cleanup that scans the disk and the live processes.
  cleanOld?: () => Promise<CleanupReport>;
}

export type Leftovers = ReturnType<typeof createLeftovers>;

export function createLeftovers({
  project: { root, night },
  activity,
  host = {},
}: {
  project: Project;
  activity: Activity;
  host?: LeftoversInputs;
}) {
  // What every pass of this run reported.
  let reported: CleanupReport | undefined;

  // A leftover is held by a process with its cwd inside, or by a job this run is working or landing.
  async function cleanOld(): Promise<CleanupReport> {
    const busy = new Set([
      ...activity.working.map((issue) => issue.number),
      ...activity.landing,
    ]);
    const held = heldBy(await liveCwds(), (l) => {
      const n = /toddler-(?:verify-|issue-|local-)(\d+)/.exec(l.path)?.[1];
      return n !== undefined && busy.has(Number(n));
    });
    return cleanLeftovers(await findLeftovers(root), { held });
  }

  return {
    async remove(): Promise<void> {
      if (!host.cleanLeftovers) return;
      try {
        const report = await (host.cleanOld ?? cleanOld)();
        if (report.removed.length || report.needsDecision.length)
          night?.note({ cleanup: report });
        // Later passes find less; keep what every pass reported.
        reported = {
          removed: [...(reported?.removed ?? []), ...report.removed],
          needsDecision: [
            ...(reported?.needsDecision ?? []).filter(
              (l) => !report.needsDecision.some((n) => n.path === l.path),
            ),
            ...report.needsDecision,
          ],
        };
      } catch (error) {
        console.error(`[cleanup] leftovers: ${(error as Error).message}`);
      }
    },
    report: () => ({ leftovers: reported }),
  };
}
