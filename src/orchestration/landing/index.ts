// Owns getting a delivered change merged: the Landing that lands and rechecks jobs; leaves following a request and delivering it to follow.ts and deliver.ts.
import { follow } from "./follow.ts";
import type { Issue } from "../../domain/issues/index.ts";
import type { Job, JobStore } from "../../domain/jobs/index.ts";
import type { Config } from "../../domain/config/index.ts";
import type { Forge } from "../../adapters/forge/index.ts";
import type { Tracker } from "../../adapters/tracker/index.ts";
import type { Command } from "../../infrastructure/utils/index.ts";
import type { Verified } from "../stage/index.ts";
import type { Clock } from "../scheduler/index.ts";
import type { Timing } from "../../domain/timing/index.ts";
export { changesParentControl, holdReason } from "./parent-control.ts";
export { landFinding, landPlan } from "./finding.ts";

// What a job left landing as; undefined when the run was interrupted (state is left to resume).
export type LandingEvent =
  "landed" | "approved" | "attention" | "merge-fix" | undefined;

// What Landing needs, and no more: Runner and tests each build one.
export interface LandingDeps {
  store: JobStore;
  deliverySignal?: AbortSignal;
  config: Config;
  clock: Clock;
  forge: Forge;
  tracker: Tracker;
  // Host git: a failure is a host fault that ends the run.
  git: (args: string[], cwd?: string) => Promise<string>;
  // The raw git command, for the host merge: a conflict is a merge fix round, any other failure pauses the issue.
  gitCommand: Command;
  verify: (job: Job, sha: string, signal: AbortSignal) => Promise<Verified>;
  // True when a failure was the forge being unreachable: landing pauses instead of failing.
  offlineAfter?: (error: unknown) => Promise<boolean>;
  // A failed online forge call: sleeps a rate limit, throws on an expired login, else returns the backoff to wait.
  failed?: (key: string, error: unknown) => Promise<number>;
  // The call under that key worked again.
  recovered?: (key: string) => void;
  // True while that call is waiting out its backoff.
  backingOff?: (key: string) => boolean;
  // Resolves once the run is online.
  online?: () => Promise<void>;
  timing?: Timing;
  disk?: () => Promise<unknown>;
  diskFailure?: (error: unknown) => Promise<boolean>;
}

// Gets approved jobs into the base: host merge + verify + deliver one job at a time, then polls until landed.
export class Landing {
  deps: LandingDeps;
  turn: Promise<void> = Promise.resolve();
  // Jobs waiting on phol's uncommitted edits to the checked-out base, with the paths in the way.
  uncommitted = new Map<number, string[]>();
  constructor(deps: LandingDeps) {
    this.deps = deps;
  }
  // Only throws: Runner wraps each landing in its attention handling. Stops waiting at once when `signal` fires.
  async land(issue: Issue, signal: AbortSignal): Promise<LandingEvent> {
    const waiting: { end?: () => void } = {};
    try {
      return await follow(
        {
          deps: this.deps,
          uncommitted: this.uncommitted,
          serial: (action) => this.serial(action),
          noteLanded: (job) => this.noteLanded(job),
        },
        issue,
        this.deps.store.state.jobs[issue.number],
        signal,
        waiting,
      );
    } catch (error) {
      this.uncommitted.delete(issue.number);
      throw error;
    } finally {
      waiting.end?.();
    }
  }
  // The landed line, with the size of the approved change against its pinned base.
  async noteLanded(job: Job) {
    const { timing, git } = this.deps;
    if (!timing) return;
    let size = {};
    try {
      const rows = (
        await git([
          "diff",
          "--numstat",
          job.sizeBase ?? job.baseSha,
          job.reviewedSha ?? job.branch,
        ])
      )
        .split("\n")
        .filter(Boolean)
        .map((row) => row.split("\t"));
      // A binary file shows "-" for both counts.
      const sum = (at: number) =>
        rows.reduce((n, row) => n + (Number(row[at]) || 0), 0);
      size = {
        files: rows.length,
        changedFiles: (
          await git([
            "diff",
            "--name-only",
            "--no-renames",
            "-z",
            job.sizeBase ?? job.baseSha,
            job.reviewedSha ?? job.branch,
          ])
        )
          .split("\0")
          .filter(Boolean),
        added: sum(0),
        removed: sum(1),
      };
    } catch {
      /* A change that cannot be measured is still landed. */
    }
    timing.record("landed", job.number, { baseSha: job.baseSha, ...size });
  }
  // Manual-merge rechecks already settled this run.
  private rechecked = new Set<number>();
  // A request left to phol (no auto-merge) that was merged by hand becomes landed. Each job is checked until it
  // settles; one backing off is skipped, so the run goes on with other work and asks again when its retry is due.
  async recheck(signal?: AbortSignal): Promise<void> {
    const { config, forge, store } = this.deps;
    if (
      config.landing !== "hold" &&
      !Object.values(store.state.jobs).some((job) => job.holdReason)
    )
      return;
    for (const job of Object.values(store.state.jobs)) {
      if (
        job.status !== "approved" ||
        (config.landing !== "hold" &&
          (!job.holdReason || job.holdReviewedSha !== job.reviewedSha)) ||
        (!job.pr && (!job.holdReason || !!forge.request)) ||
        this.rechecked.has(job.number)
      )
        continue;
      const key = `recheck #${job.number}`;
      while (!signal?.aborted && !this.deps.backingOff?.(key)) {
        try {
          await this.deps.online?.();
          const { state: polled } = await forge.poll({
            branch: job.branch,
            sha: job.deliveredSha ?? job.reviewedSha!,
            base: job.baseBranch,
            pr: job.pr,
          });
          if (signal?.aborted) return;
          this.deps.recovered?.(key);
          if (polled !== "landed") {
            this.rechecked.add(job.number);
            break;
          }
          this.deps.store.persist(job, {
            status: "landed",
            attention: undefined,
            holdReason: undefined,
          });
          this.deps.store.landedThisRun.add(job.number);
          await this.noteLanded(job);
          this.rechecked.add(job.number);
          console.log(`[issue #${job.number}] landed on ${job.baseBranch}`);
          break;
        } catch (error) {
          if (signal?.aborted) return;
          if (await this.deps.diskFailure?.(error)) throw error;
          console.error(
            `[issue #${job.number}] could not poll ${job.pr}: ${(error as Error).message}`,
          );
          if (await this.deps.offlineAfter?.(error)) continue;
          // An expired login ends the run, a rate limit sleeps and asks again; anything else backs off, noted for the run loop.
          if (!this.deps.failed) {
            this.rechecked.add(job.number);
            break;
          }
          if (await this.deps.failed(key, error)) break;
        }
      }
    }
  }
  async serial<T>(action: () => Promise<T>): Promise<T> {
    const previous = this.turn;
    let release!: () => void;
    this.turn = new Promise<void>((resolve) => (release = resolve));
    await previous;
    try {
      return await action();
    } finally {
      release();
    }
  }
}
