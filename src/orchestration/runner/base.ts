// Owns which base the run works on: finding it, reading its Parent Controls rules and pointing the tracker at it. Leaves the forge's own lookup to the adapters and the retry policy to outage.ts.
import {
  resolveParentControl,
  rulesForBase,
  type Config,
} from "../../domain/config/index.ts";
import { forgeFacts, type Forge } from "../../adapters/forge/index.ts";
import type { Base, Tracker } from "../../adapters/tracker/index.ts";
import type { Outage } from "./outage.ts";

export interface RunBase {
  // The branch the run was started on; HEAD until it starts.
  branch: string;
  // The base last read, kept so the run's end can read the same ref again with no forge call.
  read?: Base;
}
export const createRunBase = (): RunBase => ({ branch: "HEAD" });

// Reads the Parent Controls rules committed at a ref.
export type ReadRules = (
  ref: string,
) => ReturnType<typeof resolveParentControl>;

export interface BaseDeps {
  config: Config;
  forge: Forge;
  tracker: Tracker;
  outage: Pick<Outage, "retrying" | "guarded">;
  base: RunBase;
  readRules: ReadRules;
}

// The forge's base branch; a rate limit sleeps and a transient failure backs off, then asks again.
export async function forgeBase(
  deps: { outage: Pick<Outage, "guarded">; forge: Forge },
  key: string,
  branch?: string,
) {
  return (await deps.outage.guarded(key, () => deps.forge.base(branch), true))!;
}
export async function readFrom(
  deps: Pick<BaseDeps, "base" | "tracker">,
  base: Base,
): Promise<void> {
  deps.base.read = base;
  await deps.tracker.readFrom(async () => base);
}
// A finding landed since the last base read is still held by its branch. Reading that ref again, with no fetch,
// deletes the branch, so the run leaves no toddler/* branch (spec 12). A failed read leaves it to the next run's.
export async function readBaseAgain(
  deps: Pick<BaseDeps, "base" | "tracker">,
): Promise<void> {
  const last = deps.base.read;
  if (!last) return;
  try {
    await deps.tracker.readFrom(async () => last);
  } catch (error) {
    console.error(
      `[cleanup] could not read the base again: ${(error as Error).message}`,
    );
  }
}
// The default branch a run starts from, found under the same retry policy as the run itself.
export async function defaultBranch(
  deps: BaseDeps,
  plan = false,
): Promise<string> {
  deps.outage.retrying = !plan && !forgeFacts[deps.config.forge].local;
  const base = await rulesForBase(
    () => forgeBase(deps, "base"),
    deps.readRules,
  );
  await readFrom(deps, base);
  // Load read the rules from a guessed base; the run's real base is the one that counts (bad values are refused here).
  deps.config.parentControl = base.rules;
  return base.branch;
}
