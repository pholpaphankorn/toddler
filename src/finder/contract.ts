// Owns the types one finder role and the finder module share: the collaborators the run hands the module, what a role may do through its host, the session a role describes and the role's own contract. Leaves every behaviour to the files that implement it.
import type { Config, Provider, Role } from "../config/index.ts";
import type { Finding } from "../findings/index.ts";
import type { Forge } from "../forge/index.ts";
import type { Job, State } from "../jobs.ts";
import type { Command } from "../process.ts";
import type { Clock, Reservation, Scheduler } from "../scheduler.ts";
import type { StageResult, StageRunner } from "../stage/index.ts";
import type { Tracker } from "../tracker/index.ts";
import type { Alert } from "../security/index.ts";
import type { Charter } from "./testing-prompt.ts";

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
  // The host-side security scans; the default runs the scanners on the host.
  readonly securityScan?: () => Promise<{ alerts: Alert[]; failed: string[] }>;
  // Saves the run's state after a change the session made.
  save(): void;
  // Counts one issue a role wrote this run.
  wrote(role: string): void;
  git(args: string[], cwd?: string): Promise<string>;
  // True once a stage of this many minutes would not fit before the deadline.
  pastDeadlineIn(minutes: number): boolean;
  // Reads a forge or tracker call under the run's outage handling, keyed for its backoff.
  read<T>(key: string, call: () => Promise<T>): Promise<T>;
  stage(
    job: Job,
    provider: Provider,
    role: Role,
    prompt: string,
    reservation: Reservation,
    resumed: boolean,
    finder: boolean,
    repo?: string,
  ): Promise<StageResult>;
  endStage(job: Job, outcome: string, reason?: string): void;
}

// What a role may do through its host: run one session in the shared frame, and report what it found.
export interface RoleHost {
  readonly deps: FinderDeps;
  // Starts the session if a slot is free and the deadline allows it; false otherwise.
  session(spec: SessionSpec, track: Track): boolean;
  report(patch: { found?: Finding[]; charter?: Charter | "red base" }): void;
}

// One session a role runs. The frame takes the slot, marks the attempt, runs the body and releases the slot.
export interface SessionSpec {
  // The role the reservation is taken for: the review models, or the security models.
  role: "review" | "security";
  job: Job;
  // Called once a slot is held: the role marks its attempt here, so a failed one is not retried in the run.
  started?: () => void;
  // Whether the run's deadline ends the session at once (the testing session only).
  deadlineAbort?: boolean;
  body(context: {
    signal: AbortSignal;
    reservation: Reservation;
  }): Promise<void>;
  // Called with the error the body threw, after the stage is marked failed. It logs, rethrows or masks as its role needs.
  failed(error: unknown, signal: AbortSignal): void;
  // Called last, whatever happened: the role's own cleanup.
  done?(): void;
}

// The contract every finder role meets. The run loop knows only the loop name and this call.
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
