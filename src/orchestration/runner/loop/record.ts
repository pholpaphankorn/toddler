// Owns the record the steps of the run loop share: the parts they drive and what one run keeps between its passes. Leaves reading and changing it to the steps.
import type { JobStore } from "../../../domain/jobs/index.ts";
import type { Finders } from "../../finders/index.ts";
import type { Landing } from "../../landing/index.ts";
import type { PlanningGate } from "../../planning/index.ts";
import type { Agents } from "../agents/index.ts";
import type { Backlog } from "../backlog/index.ts";
import type { Activity, Control } from "../control/index.ts";
import type { Issues } from "../issues/index.ts";
import type { Outage } from "../outage/index.ts";
import type { Project } from "../project/index.ts";
import type { Workspace } from "../workspace/index.ts";

// The loop drives the whole run, so it alone is handed every part.
export interface LoopParts {
  readonly project: Project;
  readonly store: JobStore;
  readonly control: Control;
  readonly activity: Activity;
  readonly outage: Outage;
  readonly workspace: Workspace;
  readonly agents: Agents;
  readonly backlog: Backlog;
  readonly landing: Landing;
  readonly planning: PlanningGate;
  readonly issues: Issues;
  readonly finders: Finders;
}

export interface LoopRun extends LoopParts {
  // Work going on in the background; none of these rejects.
  readonly inflight: Set<Promise<void>>;
  // The first failure background work ended with; the next pass raises it.
  failure?: { error: unknown };
  // The time slept until quota came back.
  sleptMs: number;
  // The time the run sat idle waiting for a role session.
  roleWaitMs: number;
}

export const createLoopRun = (parts: LoopParts): LoopRun => ({
  ...parts,
  inflight: new Set(),
  sleptMs: 0,
  roleWaitMs: 0,
});
