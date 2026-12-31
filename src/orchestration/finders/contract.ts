// Owns the types one finder role and the finder module share: the parts the run hands the module, what a role may do through its host, the session a role describes and the role's own contract. Leaves every behaviour to the files that implement it.
import type { Job, JobStore } from "../../domain/jobs/index.ts";
import type { GateDeps } from "../finding-gate/index.ts";
import type { Agents } from "../runner/agents/index.ts";
import type { Activity, Control } from "../runner/control/index.ts";
import type { Outage } from "../runner/outage/index.ts";
import type { Project } from "../runner/project/index.ts";
import type { Reservation } from "../scheduler/index.ts";

export type Track = (promise: Promise<void>) => void;

// The parts of the run a finder session uses.
export interface FinderParts {
  readonly project: Project;
  readonly control: Control;
  readonly activity: Activity;
  readonly outage: Outage;
  readonly agents: Agents;
  readonly store: JobStore;
}

// What a role may do through its host: run one session in the shared frame.
export interface RoleHost {
  readonly parts: FinderParts;
  // Starts the session if a slot is free and the deadline allows it; false otherwise.
  session(spec: SessionSpec, track: Track): boolean;
  // What the host gate needs to file one role's findings.
  gate(role: string): GateDeps;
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
