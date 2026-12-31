// Owns which base the run works on: finding it, reading its Parent Controls rules and pointing the tracker at it. Leaves the forge's own lookup to the adapters and the retry policy to outage/.
import type { Base } from "../../../adapters/tracker/index.ts";
import { rulesForBase } from "../../../domain/config/index.ts";
import type { Outage } from "../outage/index.ts";
import type { Project } from "../project/index.ts";

// The forge's base branch; a rate limit sleeps and a transient failure backs off, then asks again.
export async function forgeBase(
  outage: Outage,
  key: string,
  branch?: string,
): Promise<Base> {
  return (await outage.guarded(key, () => outage.forge.base(branch), true))!;
}

export function createBase({
  project: { config, readRules },
  outage,
}: {
  project: Project;
  outage: Outage;
}) {
  const { tracker } = outage;
  // The base last read, kept so the run's end can read the same ref again with no forge call.
  let last: Base | undefined;

  async function readFrom(base: Base): Promise<void> {
    last = base;
    await tracker.readFrom(async () => base);
  }
  return {
    readFrom,
    // Found under the same retry policy as the run itself, unless it is only for a plan.
    async defaultBranch(plan = false): Promise<string> {
      if (!plan) outage.begin();
      const base = await rulesForBase(
        () => forgeBase(outage, "base"),
        readRules,
      );
      await readFrom(base);
      // Load read the rules from a guessed base; the run's real base is the one that counts (bad values are refused here).
      config.parentControl = base.rules;
      return base.branch;
    },
    // A finding landed since the last base read is still held by its branch. Reading that ref again, with no fetch,
    // deletes the branch, so the run leaves no toddler/* branch (spec 12). A failed read leaves it to the next run's.
    async end(): Promise<void> {
      const base = last;
      if (!base) return;
      try {
        await tracker.readFrom(async () => base);
      } catch (error) {
        console.error(
          `[cleanup] could not read the base again: ${(error as Error).message}`,
        );
      }
    },
  };
}
