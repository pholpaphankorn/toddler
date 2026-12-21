// Owns landing by a plain push to the base branch, with no request; leaves the forge API calls to the forge classes.
import { type Command } from "../../infrastructure/utils/index.ts";
import { classifyForgeError, isRejection, PushFailed } from "./errors.ts";
import { fetchBase } from "./fetch.ts";
import type { Delivered, Delivery, Polled } from "./index.ts";

// Pushes the exact SHA to the base: no force, no lease. A base that moved is `moved` (host merge again); any other rejection is refused with the forge's words.
export async function deliverPush(
  push: () => Promise<unknown>,
  input: Delivery,
): Promise<Delivered> {
  try {
    await push();
  } catch (error) {
    const message = (error as Error).message;
    // Git's own ref status line is definitive, whatever a hook's words mention.
    const refRejected = /^\s*! \[(remote )?rejected\]/m.test(message);
    if (
      !refRejected &&
      (classifyForgeError(error) === "rate-limit" || !isRejection(message))
    )
      throw new PushFailed(error);
    const escaped = input.base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // The server lost a race with a push to the base: git's old-SHA mismatch for the target ref, reported as a failed ref update.
    const lostRace = new RegExp(
      `cannot lock ref '(refs/heads/)?${escaped}': is at [0-9a-f]+ but expected [0-9a-f]+`,
    ).test(message);
    if (
      lostRace ||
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
  return { state: "landed" };
}
// With no request to read, the job is landed once its SHA is on the remote base.
export async function pollPush(
  run: Command,
  root: string,
  remote: string,
  job: { sha: string; base: string },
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
  return { state: "landed" };
}
