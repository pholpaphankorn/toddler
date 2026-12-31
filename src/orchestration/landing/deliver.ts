// Owns delivering a job's exact SHA to the forge, closing the issue and naming the request; leaves following the request to follow.ts and the host merge to host-merge.ts.
import type { Delivered } from "../../adapters/forge/index.ts";
import { MergeFixNeeded } from "./merge-fix.ts";
import {
  ancestor,
  base as forgeBase,
  merge,
  prove,
  rebuild,
  verify,
} from "./host-merge.ts";
import { CloseRefused } from "../../adapters/tracker/index.ts";
import type { Issue } from "../../domain/issues/index.ts";
import { AttentionError, type Job } from "../../domain/jobs/index.ts";
import { HostError } from "../../infrastructure/utils/index.ts";
import { modelList } from "../../domain/config/index.ts";
import type { LandingParts } from "./index.ts";
import { changesParentControl, holdReason } from "./parent-control.ts";

// The Tracker's SHA to deliver for reviewedSha; a refused close needs attention.
export async function close(
  parts: LandingParts,
  job: Job,
): Promise<string | undefined> {
  try {
    return await parts.outage.tracker.close(job.number, job.reviewedSha!);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOSPC") throw error;
    if (error instanceof CloseRefused)
      throw new AttentionError("refused", error.message);
    if (error instanceof HostError) throw error;
    throw new HostError((error as Error).message);
  }
}
// Holds the landing turn: merge the base in when it moved, verify, hand the exact SHA to the forge.
export async function deliver(
  parts: LandingParts,
  issue: Issue,
  job: Job,
  sha: string,
  signal: AbortSignal,
): Promise<{ sha: string; delivered: Delivered } | undefined> {
  const { forge } = parts.outage;
  if ((await parts.project.git(["rev-parse", job.branch])) !== job.reviewedSha)
    throw new AttentionError(
      "refused",
      "Branch changed after review; refusing to publish",
    );
  await parts.workspace.ready();
  if (signal.aborted) return;
  if (sha === job.reviewedSha) sha = (await close(parts, job)) ?? sha;
  while (!signal.aborted) {
    const { ref } = await forgeBase(parts, job, signal, true);
    const base = await parts.project.git(["rev-parse", ref]);
    const hold = await changesParentControl(
      parts.project.git,
      base,
      job.reviewedSha!,
    );
    if (hold && !forge.request) {
      if (sha !== job.reviewedSha)
        await parts.project.git([
          "update-ref",
          `refs/heads/${job.branch}`,
          sha,
          job.reviewedSha!,
        ]);
      parts.store.persist(job, {
        deliveredSha: sha,
        holdReviewedSha: job.reviewedSha,
        holdReason,
      });
      return { sha, delivered: { state: "waiting", url: job.branch } };
    }
    if (!(await ancestor(parts, base, sha))) {
      await parts.workspace.ready();
      if (signal.aborted) return;
      const ended = parts.project.timing?.span("host-merge", job.number);
      try {
        sha = await merge(parts, job, sha, base);
      } catch (error) {
        ended?.({
          result: error instanceof MergeFixNeeded ? "conflict" : "error",
        });
        throw error;
      }
      ended?.({ result: "merged" });
      await parts.workspace.ready();
      if (signal.aborted) return;
      await verify(parts, job, sha, base, signal);
      if (signal.aborted) return;
    }
    await parts.workspace.ready();
    if (signal.aborted) return;
    await prove(parts, job, sha, base);
    // Push with a merge method: the proven sha is rebuilt on the base, verified, and that rebuilt sha is what lands.
    // `sha` stays the branch side, so a moved base merges into it again, never into the rebuild.
    let landing = sha;
    const { mergeMethod } = parts.project.config;
    if (
      mergeMethod &&
      parts.project.config.landing === "push" &&
      !job.pr &&
      !hold
    ) {
      await parts.workspace.ready();
      if (signal.aborted) return;
      landing = await rebuild(
        parts,
        job,
        mergeMethod,
        sha,
        base,
        request(parts, issue, job).title,
      );
      await parts.workspace.ready();
      if (signal.aborted) return;
      await verify(parts, job, landing, base, signal);
      if (signal.aborted) return;
    }
    // Last: a sleep another call started while this one worked holds the push too.
    await parts.outage.waitOpen();
    await parts.workspace.ready();
    if (signal.aborted) return;
    // Recorded before the push: on resume the next round or delivery builds on it either way.
    // A rebuilt push is polled by its rebuilt sha whatever the forge is; empty when the rebuild is the branch as it is.
    if (forge.request) parts.store.persist(job, { deliveredSha: sha });
    if (
      mergeMethod &&
      parts.project.config.landing === "push" &&
      !job.pr &&
      !hold
    )
      parts.store.persist(job, {
        rebuiltSha: landing === sha ? undefined : landing,
      });
    else if (!forge.request && landing !== sha)
      parts.store.persist(job, { rebuiltSha: landing });
    const delivered = await forge.deliver({
      signal: parts.control.forced,
      branch: job.branch,
      sha: landing,
      base: job.baseBranch,
      pr: job.pr,
      issue: job.number,
      hold,
      ...request(parts, issue, job),
    });
    if (delivered.state !== "moved") {
      if (delivered.state === "waiting")
        parts.store.persist(job, {
          holdReviewedSha: hold ? job.reviewedSha : undefined,
          holdReason: hold ? holdReason : undefined,
        });
      return { sha, delivered };
    }
    // A "moved" that left the base where it was is a refusal in disguise: retrying would loop on the lock.
    const after = await forgeBase(parts, job, signal, true);
    if ((await parts.project.git(["rev-parse", after.ref])) === base)
      return {
        sha,
        delivered: {
          state: "refused",
          reason:
            delivered.reason ??
            `Push of ${sha} to ${job.baseBranch} was rejected as out of date, but the base did not move`,
        },
      };
    console.log(
      `[issue #${job.number}] ${job.baseBranch} moved; merging again`,
    );
  }
}
export function request(parts: LandingParts, issue: Issue, job: Job) {
  const { config } = parts.project;
  const { tracker } = parts.outage;
  const { ref, closes } = tracker.requestReference(issue);
  return {
    title: `Fix ${ref}: ${issue.title}`.slice(0, 200),
    body: `## Summary\n\nIssue ${ref} → implementation → review → ${parts.outage.forge.request?.name ?? "pull request"}\n\n${job.report?.summary ?? "Adopted from an open request."}\n\n${closes}## Evidence\n\n- **Before:** Issue ${ref} was open when assigned.\n- **After:** ${job.report?.validation ?? "see the request"}\n\n${config.verify.trim() ? `Coordinator verification (\`${config.verify}\`): passed.` : "Coordinator verification: none configured."}\n\nReviewed by ${job.reviewerModel ?? (job.reviewer ? modelList(config.roles.review.models[job.reviewer])[0] : "an earlier run")} at ${job.reviewedSha}.\n\n## Merge Danger\n\n**Door:** two-way\n\n**Blast Radius:** ${config.repository}\n\nReview the diff and any manual QA limitations before merging.\n`,
  };
}
