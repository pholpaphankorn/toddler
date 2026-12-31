// Owns the finder module the run builds: the registry of roles in run order and the Finders that start the first due role and count the issues the roles wrote. Leaves each role's steps to its own file and when to start one to runner/loop/.
import type { RunEnd } from "../../domain/outcome/index.ts";
import type { Activity, Control } from "../runner/control/index.ts";
import { FINDER_MINUTES } from "../stage/index.ts";
import type { FinderParts, FinderRole, RoleHost, Track } from "./contract.ts";
import { openSession } from "./frame.ts";
import { refactoringRole } from "./refactoring.ts";
import { securityRole, type SecurityScan } from "./security.ts";
import { testingRole } from "./testing.ts";

// The roles a run asks, in order: the first one with a session due starts, and the rest wait for the next look.
export type RoleList = (host: RoleHost) => FinderRole[];

// The built-in roles in run order. `securityScan` replaces the host's scanners in tests; a run leaves it unset.
export const defaultRoles = (
  host: RoleHost,
  options: { securityScan?: SecurityScan } = {},
): FinderRole[] => [
  securityRole(host, options.securityScan),
  refactoringRole(host),
  testingRole(host),
];

export class Finders {
  // Issues the roles wrote this run, by role.
  private readonly wrote = new Map<string, number>();
  private readonly control: Control;
  private readonly activity: Activity;
  private readonly roles: FinderRole[];

  constructor(
    parts: FinderParts,
    roles: RoleList = (host) => defaultRoles(host),
  ) {
    this.control = parts.control;
    this.activity = parts.activity;
    const { project, outage, store } = parts;
    const runId = `${Date.now()}-${Math.random()}`;
    this.roles = roles({
      parts,
      session: (spec, track) => openSession(parts, spec, track),
      gate: (role) => ({
        state: store.state,
        tracker: outage.tracker,
        config: project.config,
        forge: outage.forge,
        now: () => project.clock.now(),
        runId,
        wrote: (name) =>
          void this.wrote.set(name, (this.wrote.get(name) ?? 0) + 1),
        save: () => store.save(),
        role,
      }),
    });
  }

  // Starts the first role with a session due, asking only the roles the run holds, in registry order. One session runs at a time.
  async startDue(
    baseBranch: string,
    baseSha: string,
    track: Track,
  ): Promise<void> {
    if (this.activity.finding) return;
    for (const role of this.roles) {
      if (!this.control.loops.includes(role.loop)) continue;
      if (await role.startIfDue(baseBranch, baseSha, track)) return;
    }
  }

  report(): Pick<RunEnd, "roleIssues"> {
    return { roleIssues: this.wrote };
  }
}

// The minutes a run's fill keeps free before it starts work of its own: a finder-only run keeps the finder's budget; with issues too, the testing session's shorter one within the stage timeout.
export function fillReserveMinutes(
  loops: readonly string[],
  stageTimeoutMinutes: number,
): number {
  if (!loops.includes("implement-review")) return FINDER_MINUTES;
  return loops.includes("testing")
    ? Math.min(stageTimeoutMinutes, FINDER_MINUTES)
    : stageTimeoutMinutes;
}
