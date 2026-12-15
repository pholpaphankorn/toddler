// Owns getting a delivered change merged: CI wait, merge fixes and landing events; leaves opening the request and the forge API to the Forge.
import {
  BaseFailed,
  PushFailed,
  type Delivered,
  type Polled,
} from "../forge/index.ts";
import { MergeFixNeeded, mergeFix } from "./merge-fix.ts";
import {
  ancestor,
  base as forgeBase,
  close,
  merge,
  prove,
  pushed,
  verify,
} from "./host-merge.ts";
import type { Issue } from "../issues/index.ts";
import { AttentionError, type Job, type JobStore } from "../jobs.ts";
import { modelList, type Config } from "../config/index.ts";
import type { Forge } from "../forge/index.ts";
import type { Tracker } from "../tracker/index.ts";
import type { Command } from "../process.ts";
import type { Verified } from "../stage/index.ts";
import type { Clock } from "../scheduler.ts";
import type { Timing } from "../timing.ts";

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
  private deps: LandingDeps;
  private turn: Promise<void> = Promise.resolve();
  // Jobs waiting on phol's uncommitted edits to the checked-out base, with the paths in the way.
  uncommitted = new Map<number, string[]>();
  constructor(deps: LandingDeps) {
    this.deps = deps;
  }
  // Only throws: Runner wraps each landing in its attention handling. Stops waiting at once when `signal` fires.
  async land(issue: Issue, signal: AbortSignal): Promise<LandingEvent> {
    const waiting: { end?: () => void } = {};
    try {
      return await this.follow(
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
  private async noteLanded(job: Job) {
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
      size = { files: rows.length, added: sum(0), removed: sum(1) };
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
    if (config.autoMerge || !forge.request) return;
    for (const job of Object.values(store.state.jobs)) {
      if (
        job.status !== "approved" ||
        !job.pr ||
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
  private async follow(
    issue: Issue,
    job: Job,
    signal: AbortSignal,
    waiting: { end?: () => void },
  ): Promise<LandingEvent> {
    const { forge, config, clock } = this.deps;
    // Build on what was already pushed, so the next plain push fast-forwards it.
    let sha = (await pushed(this.deps, job)) ?? job.reviewedSha!;
    let pollFailed = false;
    const poll = async (): Promise<Polled> => {
      pollFailed = false;
      let polled;
      try {
        await this.deps.online?.();
        polled = await forge.poll({
          branch: job.branch,
          sha,
          base: job.baseBranch,
        });
      } catch (error) {
        // A failed poll is no verdict: ask again next time.
        if (!(await this.deps.offlineAfter?.(error))) {
          const backoff = await this.deps.failed?.(
            `poll #${job.number}`,
            error,
          );
          if (backoff) await clock.wait(backoff, signal);
        }
        console.error(
          `[issue #${job.number}] could not poll ${job.pr ?? job.branch}: ${(error as Error).message}`,
        );
        pollFailed = true;
        return { state: "waiting" };
      }
      this.deps.recovered?.(`poll #${job.number}`);
      const head = polled.head;
      if (!head || head === sha) return polled;
      // A head object missing locally is no push of ours.
      const is = (older: string, newer: string) =>
        ancestor(this.deps, older, newer).catch(() => false);
      // Toddler's own earlier push (before a merge fix round, or a push that then failed): a plain push fast-forwards it.
      if (await is(head, sha)) return { state: "none" };
      // Host commits pushed on reviewedSha but not recorded: carry on from them once proven.
      if (await is(job.reviewedSha!, head)) {
        await this.deps.disk?.();
        if (signal.aborted) return { state: "waiting" };
        const { ref } = await forgeBase(this.deps, job, signal);
        await this.deps.disk?.();
        if (signal.aborted) return { state: "waiting" };
        await prove(
          this.deps,
          job,
          head,
          await this.deps.git(["rev-parse", ref]),
        );
        sha = head;
        this.deps.store.persist(job, { deliveredSha: sha });
        return polled;
      }
      throw new AttentionError(
        "refused",
        `${job.pr ?? job.branch} head is ${head}, not ${sha}: someone else pushed; refusing to land it`,
      );
    };
    // Retries of a failed push or auto-merge enable; a permanent error must not loop forever.
    let failures = 0;
    let enableFailed = false;
    // Online time spent waiting on the request since the last delivery; offline time never gets here.
    let waitedMs = 0;
    // Resume re-checks the forge (or the local base) before acting.
    let polled = await poll();
    while (!signal.aborted) {
      await this.deps.online?.();
      if (signal.aborted) return;
      // A delivery that got no answer (its push, request or enable failed) may have opened the request without auto-merge:
      // that is our doing, not a human's, so deliver again, which reuses the request and enables it.
      if (enableFailed && polled.state === "auto-merge-off")
        polled = { state: "none" };
      switch (polled.state) {
        case "landed":
          this.uncommitted.delete(job.number);
          this.deps.store.persist(job, { status: "landed" });
          this.deps.store.landedThisRun.add(job.number);
          waiting.end?.();
          await this.noteLanded(job);
          console.log(`[issue #${job.number}] landed on ${job.baseBranch}`);
          return "landed";
        case "none":
        case "behind":
        case "conflict": {
          let result;
          try {
            result = await this.serial(() =>
              this.deliver(issue, job, sha, signal),
            );
          } catch (error) {
            if (signal.aborted) return; // an interrupt, not a failure
            if (
              !(error instanceof MergeFixNeeded) &&
              !(error instanceof AttentionError) &&
              (await this.deps.offlineAfter?.(error))
            )
              break; // Offline: nothing counts; the loop top waits for the network.
            if (error instanceof PushFailed) {
              // Online, forgeFailed ends a run whose call fails for an hour; without it, six failures end the landing.
              if (!this.deps.failed && ++failures > 5) throw error.cause;
              // A failed base read says nothing about the push or a pending auto-merge enable.
              const base = error instanceof BaseFailed;
              if (!base) enableFailed = true;
              console.error(
                `[issue #${job.number}] push failed, will retry: ${error.message}`,
              );
              sha = (await pushed(this.deps, job)) ?? sha;
              const backoff = await this.deps.failed?.(
                `${base ? "base" : "deliver"} #${job.number}`,
                error.cause,
              );
              if (backoff) await clock.wait(backoff, signal);
              break;
            }
            this.uncommitted.delete(job.number);
            if (!(error instanceof MergeFixNeeded)) throw error;
            return await mergeFix(
              this.deps,
              job,
              error.fix,
              await pushed(this.deps, job),
            );
          }
          if (!result) return;
          failures = 0;
          enableFailed = false;
          this.deps.recovered?.(`deliver #${job.number}`);
          waitedMs = 0;
          sha = result.sha;
          const { delivered } = result;
          if (delivered.state === "refused")
            throw new AttentionError("refused", delivered.reason);
          if (delivered.state === "uncommitted") {
            // Not stuck and not refused: phol's edits are theirs to commit or discard, and the next poll delivers again.
            if (!this.uncommitted.has(job.number))
              console.log(
                `[issue #${job.number}] waiting: uncommitted edits on ${job.baseBranch}${delivered.paths.length ? ` (${delivered.paths.join(", ")})` : ""}; commit or discard them to land`,
              );
            this.uncommitted.set(job.number, delivered.paths);
            waitedMs = 0;
            break;
          }
          this.uncommitted.delete(job.number);
          if (delivered.state === "landed") {
            polled = { state: "landed" };
            continue;
          }
          if (delivered.state === "waiting") {
            this.deps.store.persist(job, {
              status: config.autoMerge ? "landing" : "approved",
              pr: delivered.url,
            });
            console.log(`[issue #${job.number}] ${delivered.url}`);
            if (!config.autoMerge) return "approved";
          }
          break;
        }
        case "waiting":
          break;
        case "closed":
          throw new AttentionError(
            "request-closed",
            `${job.pr ?? job.branch} was closed`,
          );
        case "review-required":
          throw new AttentionError(
            "review-required",
            `${job.pr ?? job.branch} requires a human review`,
          );
        case "auto-merge-off":
          throw new AttentionError(
            "auto-merge-off",
            `auto-merge was turned off on ${job.pr ?? job.branch}`,
          );
        case "ci-failed":
          return await mergeFix(
            this.deps,
            job,
            {
              trigger: "ci-failed",
              checks: polled.checks,
            },
            await pushed(this.deps, job),
          );
      }
      const started = clock.now();
      waiting.end ??= this.deps.timing?.span("wait", job.number, {
        kind: "landing",
        reason: polled.state,
      });
      await clock.wait(config.landingPollSeconds * 1000, signal);
      if (signal.aborted) return;
      // Cap per wait so host sleep time is not counted.
      waitedMs += Math.min(
        clock.now() - started,
        config.landingPollSeconds * 1000,
      );
      polled = await poll();
      if (
        !pollFailed &&
        polled.state === "waiting" &&
        waitedMs >= config.landingTimeoutMinutes * 60_000
      )
        throw new AttentionError(
          "landing-stuck",
          `${job.pr ?? job.branch} has been waiting to land for ${config.landingTimeoutMinutes} min`,
        );
    }
  }
  private async serial<T>(action: () => Promise<T>): Promise<T> {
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
  // Holds the landing turn: merge the base in when it moved, verify, hand the exact SHA to the forge.
  private async deliver(
    issue: Issue,
    job: Job,
    sha: string,
    signal: AbortSignal,
  ): Promise<{ sha: string; delivered: Delivered } | undefined> {
    const { forge } = this.deps;
    if ((await this.deps.git(["rev-parse", job.branch])) !== job.reviewedSha)
      throw new AttentionError(
        "refused",
        "Branch changed after review; refusing to publish",
      );
    await this.deps.disk?.();
    if (signal.aborted) return;
    if (sha === job.reviewedSha) sha = (await close(this.deps, job)) ?? sha;
    while (!signal.aborted) {
      const { ref } = await forgeBase(this.deps, job, signal, true);
      const base = await this.deps.git(["rev-parse", ref]);
      if (!(await ancestor(this.deps, base, sha))) {
        await this.deps.disk?.();
        if (signal.aborted) return;
        const ended = this.deps.timing?.span("host-merge", job.number);
        try {
          sha = await merge(this.deps, job, sha, base);
        } catch (error) {
          ended?.({
            result: error instanceof MergeFixNeeded ? "conflict" : "error",
          });
          throw error;
        }
        ended?.({ result: "merged" });
        await this.deps.disk?.();
        if (signal.aborted) return;
        await verify(this.deps, job, sha, base, signal);
        if (signal.aborted) return;
      }
      await this.deps.disk?.();
      if (signal.aborted) return;
      await prove(this.deps, job, sha, base);
      // Last: a sleep another call started while this one worked holds the push too.
      await this.deps.online?.();
      await this.deps.disk?.();
      if (signal.aborted) return;
      // Recorded before the push: on resume the next round or delivery builds on it either way.
      if (forge.request) this.deps.store.persist(job, { deliveredSha: sha });
      const delivered = await forge.deliver({
        signal: this.deps.deliverySignal ?? signal,
        branch: job.branch,
        sha,
        base: job.baseBranch,
        ...this.request(issue, job),
      });
      if (delivered.state !== "moved") return { sha, delivered };
      console.log(
        `[issue #${job.number}] ${job.baseBranch} moved; merging again`,
      );
    }
  }
  private request(issue: Issue, job: Job) {
    const { config, tracker } = this.deps;
    const { ref, closes } = tracker.requestReference(issue);
    return {
      title: `Fix ${ref}: ${issue.title}`.slice(0, 200),
      body: `## Summary\n\nIssue ${ref} → implementation → review → ${this.deps.forge.request?.name ?? "pull request"}\n\n${job.report?.summary ?? "Adopted from an open request."}\n\n${closes}## Evidence\n\n- **Before:** Issue ${ref} was open when assigned.\n- **After:** ${job.report?.validation ?? "see the request"}\n\n${config.verify.trim() ? `Coordinator verification (\`${config.verify}\`): passed.` : "Coordinator verification: none configured."}\n\nReviewed by ${job.reviewerModel ?? (job.reviewer ? modelList(config.roles.review.models[job.reviewer])[0] : "an earlier run")} at ${job.reviewedSha}.\n\n## Merge Danger\n\n**Door:** two-way\n\n**Blast Radius:** ${config.repository}\n\nReview the diff and any manual QA limitations before merging.\n`,
    };
  }
}
