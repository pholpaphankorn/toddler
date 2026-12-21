// Owns the types one finder role and the finder module share: the collaborators the run hands the module, what a role may do through its host, the session a role describes and the role's own contract. Leaves every behaviour to the files that implement it.
import type { Config, Provider, Role } from "../../domain/config/index.ts";
import type { Forge } from "../../adapters/forge/index.ts";
import type { Job, State } from "../../domain/jobs/index.ts";
import type { Command, Prompt } from "../../infrastructure/utils/index.ts";
import type { Clock, Reservation, Scheduler } from "../scheduler/index.ts";
import type { StageResult, StageRunner } from "../stage/index.ts";
import type { Tracker } from "../../adapters/tracker/index.ts";

export type Track = (promise: Promise<void>) => void;

// The collaborators the run hands the finder module. Getters keep a value the run may replace current at each call.
export interface FinderDeps {
  readonly root: string;
  readonly config: Config;
  readonly state: State;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly tracker: Tracker;
  readonly forge: Forge;
  readonly stages: StageRunner;
  readonly stopping: AbortSignal;
  readonly deadline?: number;
  readonly loops: readonly string[];
  readonly findingRunId: string;
  readonly gitCommand: Command;
  // Saves the run's state after a change the session made.
  save(): void;
  // Counts one issue a role wrote this run.
  wrote(role: string): void;
  // Counts one session that gave its slot back, in the same step that frees the slot.
  sessionEnded(): void;
  git(args: string[], cwd?: string): Promise<string>;
  // True once a stage of this many minutes would not fit before the deadline.
  pastDeadlineIn(minutes: number): boolean;
  // Reads a forge or tracker call under the run's outage handling, keyed for its backoff.
  read<T>(key: string, call: () => Promise<T>): Promise<T>;
  stage(
    job: Job,
    provider: Provider,
    role: Role,
    prompt: Prompt,
    reservation: Reservation,
    resumed: boolean,
    finder: boolean,
    repo?: string,
  ): Promise<StageResult>;
  endStage(job: Job, outcome: string, reason?: string): void;
}

// What a role may do through its host: run one session in the shared frame.
export interface RoleHost {
  readonly deps: FinderDeps;
  // Starts the session if a slot is free and the deadline allows it; false otherwise.
  session(spec: SessionSpec, track: Track): boolean;
}

// One session a role runs. The frame takes the slot, calls the role's started hook, runs the body and releases the slot.
export interface SessionSpec {
  // The role the reservation is taken for: the review models for the testing role, otherwise the session's own role.
  role: "review" | "security" | "refactoring";
  job: Job;
  // Called once a slot is held: the role marks its attempt here, so a failed one is not retried in the run.
  started?: () => void;
  // Runs the role's work with the run's stop signal; the role owns its own deadline and cleanup inside it.
  body(context: {
    signal: AbortSignal;
    reservation: Reservation;
  }): Promise<void>;
  // Called with the error the body threw, after the stage is marked failed. It logs, rethrows or masks as its role needs.
  failed(error: unknown, signal: AbortSignal): void;
}

// The contract every finder role meets. The registry in finders.ts reaches a role only through its loop name and its startIfDue call.
export interface FinderRole {
  // The loop a run holds to start this role; a run not holding it never asks.
  readonly loop: string;
  // Starts one session if one is due and a slot is free; returns whether one started.
  startIfDue(
    baseBranch: string,
    baseSha: string,
    track: Track,
  ): Promise<boolean>;
}
