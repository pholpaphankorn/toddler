import assert from "node:assert/strict";
import type {
  BaseOf,
  NewIssue,
  Tracker,
} from "../src/adapters/tracker/index.ts";

// A base a tracker write reads from: the commit `ref` names, asked for at most when the write needs it.
export const baseAt =
  (ref: string): BaseOf =>
  async () => ({ branch: ref, ref });

// A finding the files tracker wrote, read back as its number and commit: the branch, SHA and file of the commit.
export async function writeFindingFile(
  tracker: Tracker,
  finding: NewIssue,
  role: string,
  label: "toddler" | "adult",
  ref: string,
) {
  const filed = await tracker.writeFinding(finding, role, label, baseAt(ref));
  assert.notEqual(filed.landed, "applied", "a files tracker writes a commit");
  if (filed.landed === "applied") throw new Error("unreachable");
  return { number: filed.number, ...filed.landed };
}
