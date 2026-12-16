// Owns landing by a plain push to the base branch, with no request; leaves the forge API calls to the forge classes.
import { type Command } from "../process.ts";
import { classifyForgeError, isRejection, PushFailed } from "./errors.ts";
import { fetchBase } from "./fetch.ts";
import type { Delivered, Delivery, Polled } from "./index.ts";

// Pushes the exact SHA to the base: no force, no lease. A base that moved is `moved` (host merge again); any other rejection is refused with the forge's words.
export async function deliverPush(
  push: () => Promise<unknown>,
  input: Delivery,
  // Run once the push is on the base: with no request to say "Closes #N", the forge issue is closed here.
  close?: () => Promise<unknown>,
): Promise<Delivered> {
  try {
    await push();
  } catch (error) {
    const message = (error as Error).message;
    if (classifyForgeError(error) === "rate-limit" || !isRejection(message))
      throw new PushFailed(error);
    // Git's own ref status line, not a hook's words that happen to mention it.
    if (
      /^\s*! \[rejected\]\s.*\((non-fast-forward|fetch first)\)\s*$/m.test(
        message,
      )
    )
      return {
        state: "moved",
        reason: `Push of ${input.sha} to ${input.base} was rejected: ${message}`,
      };
    return {
      state: "refused",
      reason: `Push of ${input.sha} to ${input.base} was rejected: ${message}`,
    };
  }
  // Interrupted after the push: the next poll finds it on the base and closes the issue.
  if (input.signal?.aborted)
    throw new PushFailed(new Error("interrupted before closing the issue"));
  await close?.();
  return { state: "landed" };
}
// With no request to read, the job is landed once its SHA is on the remote base.
export async function pollPush(
  run: Command,
  root: string,
  remote: string,
  job: { sha: string; base: string },
  // A push that landed but whose closure failed or was cut off is finished here, before the job is recorded as landed.
  close?: () => Promise<unknown>,
): Promise<Polled> {
  await fetchBase(root, remote, job.base, run);
  try {
    await run(
      "git",
      ["merge-base", "--is-ancestor", job.sha, `${remote}/${job.base}`],
      { cwd: root },
    );
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return { state: "none" };
    throw error;
  }
  await close?.();
  return { state: "landed" };
}
