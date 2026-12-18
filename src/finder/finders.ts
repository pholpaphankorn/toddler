// Owns the finder module the run builds: the registry of roles in run order, the Finders that start the first due role, and the busy flag. Leaves each role's steps to its own file and the run loop's fill to runner/index.ts.
import { FINDER_MINUTES } from "../stage/index.ts";
import type { FinderDeps, FinderRole, RoleHost, Track } from "./contract.ts";
import { openSession, type Slot } from "./frame.ts";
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
  private readonly slot: Slot = {};
  private readonly roles: FinderRole[];
  private readonly deps: FinderDeps;

  constructor(
    deps: FinderDeps,
    roles: RoleList = (host) => defaultRoles(host),
  ) {
    this.deps = deps;
    const host: RoleHost = {
      deps,
      session: (spec, track) => openSession(deps, this.slot, spec, track),
    };
    this.roles = roles(host);
  }

  // Whether a session holds the slot now: one runs at a time, and a running one takes a slot from the issues.
  get busy(): boolean {
    return this.slot.running !== undefined;
  }

  // Starts the first role with a session due, asking only the roles the run holds, in registry order.
  async startDue(
    baseBranch: string,
    baseSha: string,
    track: Track,
  ): Promise<void> {
    if (this.busy) return;
    for (const role of this.roles) {
      if (!this.deps.loops.includes(role.loop)) continue;
      if (await role.startIfDue(baseBranch, baseSha, track)) return;
    }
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
