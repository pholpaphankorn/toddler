// Owns delivering a job's exact SHA to the forge, closing the issue and naming the request; leaves following the request to follow.ts and the host merge to host-merge.ts.
import type { Delivered } from "../forge/index.ts";
import { MergeFixNeeded } from "./merge-fix.ts";
import {
  ancestor,
  base as forgeBase,
  merge,
  prove,
  rebuild,
  verify,
} from "./host-merge.ts";
import { CloseRefused } from "../tracker/index.ts";
import type { Issue } from "../issues/index.ts";
import { AttentionError, type Job } from "../jobs.ts";
import { HostError } from "../stage/index.ts";
import { modelList } from "../config/index.ts";
import type { HostMergeDeps } from "./host-merge.ts";
import type { LandingDeps } from "./index.ts";
import { isDeepStrictEqual } from "node:util";

// The Tracker's SHA to deliver for reviewedSha; a refused close needs attention.
export async function close(
  deps: HostMergeDeps,
  job: Job,
): Promise<string | undefined> {
  try {
    return await deps.tracker.close(job.number, job.reviewedSha!);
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
  deps: LandingDeps,
  issue: Issue,
  job: Job,
  sha: string,
  signal: AbortSignal,
): Promise<{ sha: string; delivered: Delivered } | undefined> {
  const { forge } = deps;
  if ((await deps.git(["rev-parse", job.branch])) !== job.reviewedSha)
    throw new AttentionError(
      "refused",
      "Branch changed after review; refusing to publish",
    );
  await deps.disk?.();
  if (signal.aborted) return;
  if (sha === job.reviewedSha) sha = (await close(deps, job)) ?? sha;
  while (!signal.aborted) {
    const { ref } = await forgeBase(deps, job, signal, true);
    const base = await deps.git(["rev-parse", ref]);
    const path = ".sandcastle/config.json";
    const rules = async (revision: string) => {
      if (!(await deps.git(["ls-tree", "--name-only", revision, "--", path])))
        return undefined;
      return JSON.parse(await deps.git(["show", `${revision}:${path}`]))
        .parentControl;
    };
    const changed = await deps.git([
      "diff",
      "--name-only",
      `${base}...${job.reviewedSha!}`,
      "--",
      path,
    ]);
    const hold =
      !!changed &&
      !isDeepStrictEqual(
        await rules(await deps.git(["merge-base", base, job.reviewedSha!])),
        await rules(job.reviewedSha!),
      );
    deps.store.persist(job, {
      holdReason: hold
        ? "parent control rules are waiting for phol to merge"
        : undefined,
    });
    if (hold && !forge.request)
      return { sha, delivered: { state: "waiting", url: job.branch } };
    if (!(await ancestor(deps, base, sha))) {
      await deps.disk?.();
      if (signal.aborted) return;
      const ended = deps.timing?.span("host-merge", job.number);
      try {
        sha = await merge(deps, job, sha, base);
      } catch (error) {
        ended?.({
          result: error instanceof MergeFixNeeded ? "conflict" : "error",
        });
        throw error;
      }
      ended?.({ result: "merged" });
      await deps.disk?.();
      if (signal.aborted) return;
      await verify(deps, job, sha, base, signal);
      if (signal.aborted) return;
    }
    await deps.disk?.();
    if (signal.aborted) return;
    await prove(deps, job, sha, base);
    // Push with a merge method: the proven sha is rebuilt on the base, verified, and that rebuilt sha is what lands.
    // `sha` stays the branch side, so a moved base merges into it again, never into the rebuild.
    let landing = sha;
    const { mergeMethod } = deps.config;
    if (mergeMethod && deps.config.landing === "push" && !job.pr && !hold) {
      await deps.disk?.();
      if (signal.aborted) return;
      landing = await rebuild(
        deps,
        job,
        mergeMethod,
        sha,
        base,
        request(deps, issue, job).title,
      );
      await deps.disk?.();
      if (signal.aborted) return;
      await verify(deps, job, landing, base, signal);
      if (signal.aborted) return;
    }
    // Last: a sleep another call started while this one worked holds the push too.
    await deps.online?.();
    await deps.disk?.();
    if (signal.aborted) return;
    // Recorded before the push: on resume the next round or delivery builds on it either way.
    // A rebuilt push is polled by its rebuilt sha whatever the forge is; empty when the rebuild is the branch as it is.
    if (forge.request) deps.store.persist(job, { deliveredSha: sha });
    if (mergeMethod && deps.config.landing === "push" && !job.pr && !hold)
      deps.store.persist(job, {
        rebuiltSha: landing === sha ? undefined : landing,
      });
    else if (!forge.request && landing !== sha)
      deps.store.persist(job, { rebuiltSha: landing });
    const delivered = await forge.deliver({
      signal: deps.deliverySignal ?? signal,
      branch: job.branch,
      sha: landing,
      base: job.baseBranch,
      pr: job.pr,
      issue: job.number,
      hold,
      ...request(deps, issue, job),
    });
    if (delivered.state !== "moved") return { sha, delivered };
    // A "moved" that left the base where it was is a refusal in disguise: retrying would loop on the lock.
    const after = await forgeBase(deps, job, signal, true);
    if ((await deps.git(["rev-parse", after.ref])) === base)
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
export function request(deps: LandingDeps, issue: Issue, job: Job) {
  const { config, tracker } = deps;
  const { ref, closes } = tracker.requestReference(issue);
  return {
    title: `Fix ${ref}: ${issue.title}`.slice(0, 200),
    body: `## Summary\n\nIssue ${ref} → implementation → review → ${deps.forge.request?.name ?? "pull request"}\n\n${job.report?.summary ?? "Adopted from an open request."}\n\n${closes}## Evidence\n\n- **Before:** Issue ${ref} was open when assigned.\n- **After:** ${job.report?.validation ?? "see the request"}\n\n${config.verify.trim() ? `Coordinator verification (\`${config.verify}\`): passed.` : "Coordinator verification: none configured."}\n\nReviewed by ${job.reviewerModel ?? (job.reviewer ? modelList(config.roles.review.models[job.reviewer])[0] : "an earlier run")} at ${job.reviewedSha}.\n\n## Merge Danger\n\n**Door:** two-way\n\n**Blast Radius:** ${config.repository}\n\nReview the diff and any manual QA limitations before merging.\n`,
  };
}
