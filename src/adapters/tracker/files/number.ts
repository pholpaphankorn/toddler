// Owns numbering a new finding: the highest issue number a base holds or a pending finding branch claims. Leaves writing the file to finding.ts.
import type { Command } from "../../../infrastructure/utils/index.ts";
import { gitIn } from "./commit.ts";

// The highest number a pending finding branch claims, 0 when none does. The branch name carries the number, so the
// next writer numbers above it even before its file reaches the base.
export async function claimedFloor(
  git: Command,
  root: string,
): Promise<number> {
  const names = (
    await gitIn(git, root)(
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/heads/toddler",
    )
  ).split("\n");
  return Math.max(
    0,
    ...names.map((name) => Number(/finding-(\d+)$/.exec(name)?.[1] ?? 0)),
  );
}

// The highest issue number among the spec files' names, above `floor`.
export function highestNumber(names: string[], floor: number): number {
  return Math.max(
    floor,
    ...names.map((file) =>
      Number(/^\d+-[^/]+\/issues\/(\d+)/.exec(file)?.[1] ?? 0),
    ),
  );
}
