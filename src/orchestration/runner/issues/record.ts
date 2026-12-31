// Owns the record the steps of the implement-review loop share: the parts they use and what the loop remembers about its issues during a run. Leaves reading and changing it to the steps.
import type { JobStore } from "../../../domain/jobs/index.ts";
import type { Landing } from "../../landing/index.ts";
import type { PlanningGate } from "../../planning/index.ts";
import type { Agents } from "../agents/index.ts";
import type { Backlog } from "../backlog/index.ts";
import type { Activity, Control } from "../control/index.ts";
import type { Outage } from "../outage/index.ts";
import type { Project } from "../project/index.ts";
import type { Workspace } from "../workspace/index.ts";

export interface IssueParts {
  project: Project;
  control: Control;
  activity: Activity;
  outage: Outage;
  workspace: Workspace;
  agents: Agents;
  store: JobStore;
  backlog: Backlog;
  landing: Landing;
  planning: PlanningGate;
}

export interface IssueRun extends IssueParts {
  // Issues this run has already taken up, so their failure budget resets once per run.
  readonly retried: Set<number>;
  // Whether a ready issue or waiting job got no provider.
  heldByQuota: boolean;
  // Issues the last pass held back for quota.
  heldIssues: number[];
  // What closes the open quota wait of each issue held back for quota.
  readonly quotaWaits: Map<number, () => void>;
  onAttention?: () => void;
}

export const createIssueRun = (parts: IssueParts): IssueRun => ({
  ...parts,
  retried: new Set(),
  heldByQuota: false,
  heldIssues: [],
  quotaWaits: new Map(),
});
