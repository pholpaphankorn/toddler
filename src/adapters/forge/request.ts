// Owns pushing and opening or reusing a request; leaves the forge API calls to the forge classes.
import { HostError } from "../../infrastructure/utils/index.ts";
import { classifyForgeError, isRejection, PushFailed } from "./errors.ts";
import type { Delivered, Delivery } from "./index.ts";

// Shared by GitHub and GitLab: push the exact SHA, reuse or open the request, (re)enable auto-merge.
export async function deliverRequest(
  forge: {
    findRequest(
      branch: string,
    ): Promise<{ url: string; open: boolean } | undefined>;
    openRequest(input: Delivery): Promise<string>;
    enableAutoMerge(url: string, sha: string): Promise<void>;
    disableAutoMerge(url: string): Promise<void>;
  },
  push: () => Promise<unknown>,
  autoMerge: boolean,
  input: Delivery,
): Promise<Delivered> {
  if (input.hold) {
    try {
      const existing = await forge.findRequest(input.branch);
      if (existing?.open) await forge.disableAutoMerge(existing.url);
      input.signal?.throwIfAborted();
    } catch (error) {
      throw new PushFailed(error);
    }
  }
  // Plain push, no lease or force: a rejection (someone else pushed, protected branch) is never worked around.
  try {
    await push();
  } catch (error) {
    // Only a real rejection is refused; a rate limit or network error is the caller's to retry.
    if (
      classifyForgeError(error) === "rate-limit" ||
      !isRejection((error as Error).message)
    )
      throw new PushFailed(error);
    return {
      state: "refused",
      reason: `Push of ${input.sha} to ${input.branch} was rejected: ${(error as Error).message}`,
    };
  }
  input.signal?.throwIfAborted();
  let url: string;
  try {
    const existing = await forge.findRequest(input.branch);
    input.signal?.throwIfAborted();
    url = existing?.open ? existing.url : await forge.openRequest(input);
  } catch (error) {
    if (error instanceof HostError) throw error;
    throw new PushFailed(error);
  }
  if (autoMerge) {
    input.signal?.throwIfAborted();
    try {
      await forge.enableAutoMerge(url, input.sha);
    } catch (error) {
      if (
        classifyForgeError(error) === "rate-limit" ||
        !isRejection((error as Error).message)
      )
        throw new PushFailed(error, true);
      return {
        state: "refused",
        reason: `Could not enable auto-merge on ${url}: ${(error as Error).message}`,
      };
    }
  }
  return { state: "waiting", url };
}
