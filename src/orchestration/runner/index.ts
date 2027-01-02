// Owns building a run: its parts, each handed only parts built before it, and the loop that drives them; and what code outside runner/ may use of the parts. Leaves the loop to loop/ and what each part hides to its own folder.
import type { JobStore } from "../../domain/jobs/index.ts";
import { Finders, type RoleList } from "../finders/index.ts";
import { Landing } from "../landing/index.ts";
import { PlanningGate, type PlanningInputs } from "../planning/index.ts";
import { Scheduler } from "../scheduler/index.ts";
import { createAgents, type AgentInputs } from "./agents/index.ts";
import { createBacklog } from "./backlog/index.ts";
import { createActivity, createControl, type Terms } from "./control/index.ts";
import { createIssues } from "./issues/index.ts";
import { createLoop } from "./loop/index.ts";
import { createOutage, type RemoteInputs } from "./outage/index.ts";
import { createProject, type ProjectInputs } from "./project/index.ts";
import { createWorkspace, type WorkspaceInputs } from "./workspace/index.ts";

export { StageFailure } from "../stage/index.ts";
export { loadState, type Job } from "../../domain/jobs/index.ts";

// What other code may use of the parts: their types, and the check that a host can be reached.
export type { Agents } from "./agents/index.ts";
export type { Backlog } from "./backlog/index.ts";
export type { Activity, Control } from "./control/index.ts";
export { httpsProbe, type Outage, type RemoteInputs } from "./outage/index.ts";
export type { Project } from "./project/index.ts";
export type { Workspace } from "./workspace/index.ts";

// What a run is given. Each group belongs to the part that uses it, which also sets its defaults.
export interface RunOptions {
  project: ProjectInputs;
  // The saved jobs, and what saves them.
  store: JobStore;
  terms?: Terms;
  // The forge and the tracker, and how they are reached.
  remote?: RemoteInputs;
  // This computer's disk and what earlier work left on it.
  host?: WorkspaceInputs;
  agents: AgentInputs;
  planning?: PlanningInputs;
  // The finder roles a run asks, in order; default: the built-in roles.
  finders?: RoleList;
}

export type Run = ReturnType<typeof createRun>;

// Builds one run and starts nothing: the session waits, sweeps and stops through the parts, before and while `run` goes.
// A part is handed what is built so far; its own type names the parts it may use.
export function createRun(options: RunOptions) {
  const { store, terms, remote, host, agents: inputs } = options;
  const project = createProject(options.project);
  const control = createControl({ project, terms });
  const activity = createActivity();
  const scheduler = new Scheduler({ ...project, ...inputs });

  const outage = createOutage({ project, control, scheduler, remote });
  const ground = { project, store, control, activity, outage };
  const workspace = createWorkspace({ ...ground, host });
  const agents = createAgents({ ...ground, workspace, scheduler, inputs });
  const base = { ...ground, workspace, agents };

  const backlog = createBacklog(base);
  const landing = new Landing(base);
  const finders = new Finders(base, options.finders);
  const planning = new PlanningGate({
    ...base,
    backlog,
    inputs: options.planning,
  });
  const issues = createIssues({ ...base, backlog, landing, planning });

  const parts = { ...base, backlog, landing, finders, planning, issues };
  return { ...parts, run: createLoop(parts) };
}
