// Owns following one request until it lands: polling, retrying a failed delivery and the attention cases; leaves delivering and merge fix rounds to deliver.ts and merge-fix.ts.
import {
  BaseFailed,
  PushFailed,
  type Polled,
} from "../../adapters/forge/index.ts";
import { MergeFixNeeded, mergeFix } from "./merge-fix.ts";
import { ancestor, base as forgeBase, prove } from "./host-merge.ts";
import { deliver } from "./deliver.ts";
import type { Issue } from "../../domain/issues/index.ts";
import { AttentionError, type Job } from "../../domain/jobs/index.ts";
import type { LandingDeps, LandingEvent } from "./index.ts";
import type { HostMergeDeps } from "./host-merge.ts";

// The host commits last handed to the forge on top of reviewedSha (host merges, close commit), if any.
export async function pushed(
  deps: HostMergeDeps,
  job: Job,
): Promise<string | undefined> {
  const sha = job.deliveredSha;
  if (
    sha &&
    sha !== job.reviewedSha &&
    (await ancestor(deps, job.reviewedSha!, sha))
  )
    return sha;
}
// What following a request uses of the Landing.
export interface FollowDeps {
  deps: LandingDeps;
  // Jobs waiting on uncommitted edits to the checked-out base, with the paths in the way.
  uncommitted: Map<number, string[]>;
  // One job at a time through the host merge and delivery.
  serial<T>(action: () => Promise<T>): Promise<T>;
  noteLanded(job: Job): Promise<void>;
}
export async function follow(
  landing: FollowDeps,
  issue: Issue,
  job: Job,
  signal: AbortSignal,
  waiting: { end?: () => void },
): Promise<LandingEvent> {
  const { forge, config, clock } = landing.deps;
  // Build on what was already pushed, so the next plain push fast-forwards it.
  let sha = (await pushed(landing.deps, job)) ?? job.reviewedSha!;
  let pollFailed = false;
  const poll = async (): Promise<Polled> => {
    pollFailed = false;
    let polled;
    try {
      await landing.deps.online?.();
      polled = await forge.poll({
        branch: job.branch,
        sha: job.rebuiltSha ?? sha,
        base: job.baseBranch,
        pr: job.pr,
      });
    } catch (error) {
      // A failed poll is no verdict: ask again next time.
      if (!(await landing.deps.offlineAfter?.(error))) {
        const backoff = await landing.deps.failed?.(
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
    landing.deps.recovered?.(`poll #${job.number}`);
    const head = polled.head;
    if (!head || head === sha) return polled;
    // A head object missing locally is no push of ours.
    const is = (older: string, newer: string) =>
      ancestor(landing.deps, older, newer).catch(() => false);
    // Toddler's own earlier push (before a merge fix round, or a push that then failed): a plain push fast-forwards it.
    if (await is(head, sha)) return { state: "none" };
    // Host commits pushed on reviewedSha but not recorded: carry on from them once proven.
    if (await is(job.reviewedSha!, head)) {
      await landing.deps.disk?.();
      if (signal.aborted) return { state: "waiting" };
      const { ref } = await forgeBase(landing.deps, job, signal);
      await landing.deps.disk?.();
      if (signal.aborted) return { state: "waiting" };
      await prove(
        landing.deps,
        job,
        head,
        await landing.deps.git(["rev-parse", ref]),
      );
      sha = head;
      landing.deps.store.persist(job, { deliveredSha: sha });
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
    await landing.deps.online?.();
    if (signal.aborted) return;
    // A delivery that got no answer (its push, request or enable failed) may have opened the request without auto-merge:
    // that is our doing, not a human's, so deliver again, which reuses the request and enables it.
    if ((enableFailed || job.holdReason) && polled.state === "auto-merge-off")
      polled = { state: "none" };
    switch (polled.state) {
      case "landed":
        landing.uncommitted.delete(job.number);
        // Landed by push: no request closes the forge issue, so it is closed here, after landed is saved and retried by the runner if it fails.
        const closing =
          config.landing === "push" && !job.pr
            ? forge.closeIssue?.(job.number)
            : undefined;
        landing.deps.store.persist(job, {
          status: "landed",
          ...(config.landing === "push" && !job.pr && { landedByPush: true }),
          ...(closing && { closePending: true }),
        });
        if (closing)
          await closing().then(
            () => landing.deps.store.persist(job, { closePending: undefined }),
            (error) =>
              console.error(
                `[issue #${job.number}] could not close the issue, will retry: ${(error as Error).message}`,
              ),
          );
        landing.deps.store.landedThisRun.add(job.number);
        waiting.end?.();
        await landing.noteLanded(job);
        console.log(`[issue #${job.number}] landed on ${job.baseBranch}`);
        return "landed";
      case "none":
      case "behind":
      case "conflict": {
        let result;
        try {
          result = await landing.serial(() =>
            deliver(landing.deps, issue, job, sha, signal),
          );
        } catch (error) {
          if (signal.aborted) return; // an interrupt, not a failure
          if (
            !(error instanceof MergeFixNeeded) &&
            !(error instanceof AttentionError) &&
            (await landing.deps.offlineAfter?.(error))
          )
            break; // Offline: nothing counts; the loop top waits for the network.
          if (error instanceof PushFailed) {
            // Online, forgeFailed ends a run whose call fails for an hour; without it, six failures end the landing.
            if (!landing.deps.failed && ++failures > 5) throw error.cause;
            // A failed base read says nothing about the push or a pending auto-merge enable.
            const base = error instanceof BaseFailed;
            if (!base) enableFailed = true;
            console.error(
              `[issue #${job.number}] push failed, will retry: ${error.message}`,
            );
            sha = (await pushed(landing.deps, job)) ?? sha;
            const backoff = await landing.deps.failed?.(
              `${base ? "base" : "deliver"} #${job.number}`,
              error.cause,
            );
            if (backoff) await clock.wait(backoff, signal);
            break;
          }
          landing.uncommitted.delete(job.number);
          if (!(error instanceof MergeFixNeeded)) throw error;
          return await mergeFix(
            landing.deps,
            job,
            error.fix,
            await pushed(landing.deps, job),
          );
        }
        if (!result) return;
        failures = 0;
        enableFailed = false;
        landing.deps.recovered?.(`deliver #${job.number}`);
        waitedMs = 0;
        sha = result.sha;
        const { delivered } = result;
        if (delivered.state === "refused")
          throw new AttentionError(
            config.landing === "push" && !job.pr ? "push-refused" : "refused",
            delivered.reason,
          );
        if (delivered.state === "uncommitted") {
          // Not stuck and not refused: phol's edits are theirs to commit or discard, and the next poll delivers again.
          if (!landing.uncommitted.has(job.number))
            console.log(
              `[issue #${job.number}] waiting: uncommitted edits on ${job.baseBranch}${delivered.paths.length ? ` (${delivered.paths.join(", ")})` : ""}; commit or discard them to land`,
            );
          landing.uncommitted.set(job.number, delivered.paths);
          waitedMs = 0;
          break;
        }
        landing.uncommitted.delete(job.number);
        if (delivered.state === "landed") {
          polled = { state: "landed" };
          continue;
        }
        if (delivered.state === "waiting") {
          landing.deps.store.persist(job, {
            status:
              config.landing === "hold" || job.holdReason
                ? "approved"
                : "landing",
            pr: landing.deps.forge.request ? delivered.url : undefined,
          });
          console.log(`[issue #${job.number}] ${delivered.url}`);
          if (config.landing === "hold" || job.holdReason) return "approved";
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
          landing.deps,
          job,
          {
            trigger: "ci-failed",
            checks: polled.checks,
          },
          await pushed(landing.deps, job),
        );
    }
    const started = clock.now();
    waiting.end ??= landing.deps.timing?.span("wait", job.number, {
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
