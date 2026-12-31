// Owns getting a delivered change merged: the Landing that lands and rechecks jobs; leaves following a request and delivering it to follow.ts and deliver.ts.
import { follow } from "./follow.ts";
import type { Issue } from "../../domain/issues/index.ts";
import type { Job, JobStore } from "../../domain/jobs/index.ts";
import type { Agents } from "../runner/agents/index.ts";
import type { Control } from "../runner/control/index.ts";
import type { Outage } from "../runner/outage/index.ts";
import type { Project } from "../runner/project/index.ts";
import type { Workspace } from "../runner/workspace/index.ts";
import { retries } from "./host-merge.ts";
export { changesParentControl, holdReason } from "./parent-control.ts";
export { landFinding, landPlan } from "./finding.ts";

// What a job left landing as; undefined when the run was interrupted (state is left to resume).
export type LandingEvent =
  "landed" | "approved" | "attention" | "merge-fix" | undefined;

// The parts of the run landing uses.
export interface LandingParts {
  project: Project;
  control: Control;
  outage: Outage;
  workspace: Workspace;
  agents: Agents;
  store: JobStore;
}

// Gets approved jobs into the base: host merge + verify + deliver one job at a time, then polls until landed.
export class Landing {
  readonly parts: LandingParts;
  turn: Promise<void> = Promise.resolve();
  // Jobs waiting on phol's uncommitted edits to the checked-out base, with the paths in the way.
  uncommitted = new Map<number, string[]>();
  constructor(parts: LandingParts) {
    this.parts = parts;
  }
  // Only throws: the implement-review loop wraps each landing in its attention handling. Stops waiting at once when `signal` fires.
  async land(issue: Issue, signal: AbortSignal): Promise<LandingEvent> {
    const waiting: { end?: () => void } = {};
    try {
      return await follow(
        this,
        issue,
        this.parts.store.state.jobs[issue.number],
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
    const { timing, git } = this.parts.project;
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
    const { project, outage, workspace, store } = this.parts;
    const { config } = project;
    const { forge } = outage;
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
      while (!signal?.aborted && !outage.backingOff(key)) {
        try {
          await outage.waitOpen();
          const { state: polled } = await forge.poll({
            branch: job.branch,
            sha: job.deliveredSha ?? job.reviewedSha!,
            base: job.baseBranch,
            pr: job.pr,
          });
          if (signal?.aborted) return;
          outage.recovered(key);
          if (polled !== "landed") {
            this.rechecked.add(job.number);
            break;
          }
          store.persist(job, {
            status: "landed",
            attention: undefined,
            holdReason: undefined,
          });
          store.landedThisRun.add(job.number);
          await this.noteLanded(job);
          this.rechecked.add(job.number);
          console.log(`[issue #${job.number}] landed on ${job.baseBranch}`);
          break;
        } catch (error) {
          if (signal?.aborted) return;
          if (await workspace.isDiskFailure(error)) throw error;
          console.error(
            `[issue #${job.number}] could not poll ${job.pr}: ${(error as Error).message}`,
          );
          if (await outage.offlineAfter(error)) continue;
          // An expired login ends the run, a rate limit sleeps and asks again; anything else backs off, noted for the run loop.
          if (!retries(this.parts)) {
            this.rechecked.add(job.number);
            break;
          }
          if (await outage.failed(key, error)) break;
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
