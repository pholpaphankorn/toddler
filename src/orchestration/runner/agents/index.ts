// Owns putting an agent to work for the run: running a stage or the project's checks, and the instructions a stage's prompt starts with. Leaves the call's rules to stage-call.ts, logins to logins.ts, the texts to prompts.ts, the stage itself to stage/, and which stage runs and what its result means to its callers.
import type { Provider } from "../../../domain/config/index.ts";
import type { Job } from "../../../domain/jobs/index.ts";
import type { RunEnd } from "../../../domain/outcome/index.ts";
import {
  joinPrompts,
  type Prompt,
} from "../../../infrastructure/utils/index.ts";
import type { Scheduler, SchedulerOptions } from "../../scheduler/index.ts";
import type {
  SlotWait,
  StageResult,
  StageRunner,
  Verified,
} from "../../stage/index.ts";
import type { Control } from "../control/index.ts";
import type { Project } from "../project/index.ts";
import type { Workspace } from "../workspace/index.ts";
import { rolePrompt, skillInstructions } from "./prompts.ts";
import { createStageCalls, type StageCall } from "./stage-call.ts";

export type { StageCall } from "./stage-call.ts";

export interface Agents {
  // Reserves a provider and knows its quota; every stage runs under a reservation it gave.
  readonly scheduler: Scheduler;
  // The stage without the run's rules around it: for scoring, planning and replays, which have their own.
  readonly stages: StageRunner;
  // Runs one stage once the machine, the forge, the disk, the login and the deadline allow it. A failure has already put its provider to sleep where that is due.
  stage(call: StageCall): Promise<StageResult>;
  // Closes the timing record of the job's last stage, once its caller knows how it ended.
  endStage(job: Job, outcome: string, reason?: string): void;
  // Runs the project's checks on a commit. A failure for want of disk is thrown, not a verdict.
  verify(job: Job, sha: string, signal: AbortSignal): Promise<Verified>;
  // What a stage's prompt starts with: the role's instructions and rules, then the skills the provider must load.
  instructions(
    role: "implementation" | "review",
    provider: Provider,
    job: Job,
  ): Promise<Prompt>;
  report(): Pick<RunEnd, "providers" | "quotas" | "slotWaits">;
}

export interface AgentInputs
  // What the run's scheduler picks a provider by.
  extends Pick<SchedulerOptions, "quotas" | "ranker"> {
  // Default: none, for `toddler plan` and tests that never run a stage.
  stage?: StageRunner;
  /** Takes a machine session slot; a stage holds it from before its login renewal until it ends. */
  acquireSlot?: (what: string, signal?: AbortSignal) => Promise<() => void>;
  // Waits for a machine session slot so far; the summary lists them.
  slotWaits?: () => SlotWait[];
  // The role's instructions and rules; default: the project's own or the bundled ones.
  rolePrompt?: (role: "implementation" | "review") => Promise<Prompt>;
}

const unavailable: StageRunner = {
  run: async () => {
    throw new Error("No stage runner configured");
  },
  verify: async () => {
    throw new Error("No stage runner configured");
  },
};

export function createAgents({
  project,
  control,
  workspace,
  scheduler,
  inputs: {
    stage: stages = unavailable,
    acquireSlot,
    slotWaits = () => [],
    rolePrompt: promptFor = (role) => rolePrompt(project, role),
  },
}: {
  project: Project;
  control: Control;
  workspace: Workspace;
  scheduler: Scheduler;
  inputs: AgentInputs;
}): Agents {
  const { config } = project;
  const calls = createStageCalls({
    project,
    control,
    workspace,
    scheduler,
    stages,
    acquireSlot,
  });
  return {
    scheduler,
    stages,
    ...calls,
    async verify(job, sha, signal) {
      const result = await stages.verify(job, sha, signal, () =>
        workspace.ready(signal),
      );
      if (
        !result.passed &&
        (await workspace.isDiskFailure(new Error(result.output)))
      )
        throw Object.assign(
          new Error(`ENOSPC during verification: ${result.output}`),
          { code: "ENOSPC" },
        );
      return result;
    },
    instructions: async (role, provider, job) =>
      joinPrompts([
        await promptFor(role),
        skillInstructions(config, provider, role, job),
      ]),
    report: () => ({
      providers: config.providers,
      quotas: scheduler.quotas,
      slotWaits: slotWaits(),
    }),
  };
}
