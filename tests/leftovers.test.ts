import test from "node:test";
import assert from "node:assert/strict";
import { cleanLeftovers, type Leftover } from "../src/leftovers.ts";

const DAY = 86_400_000;
const mk = (
  path: string,
  kind: Leftover["kind"] = "preserved-worktree",
): Leftover => ({ kind, path });

async function run(
  ages: Record<string, number>,
  o: { held?: string[]; dirty?: string[] } = {},
) {
  const gone: string[] = [];
  const report = await cleanLeftovers(
    Object.keys(ages).map((p) => mk(p)),
    {
      now: 100 * DAY,
      ageMs: (p) => ages[p] * DAY,
      held: (l) => (o.held ?? []).includes(l.path),
      isDirty: async (l) => (o.dirty ?? []).includes(l.path),
      remove: async (l) => void gone.push(l.path),
    },
  );
  return { report, gone };
}

test("eight days old is removed, six days old is kept", async () => {
  const { report, gone } = await run({ old: 8, young: 6 });
  assert.deepEqual(gone, ["old"]);
  assert.deepEqual(
    report.removed.map((l) => l.path),
    ["old"],
  );
});

test("a leftover a live run holds is kept", async () => {
  const { report, gone } = await run({ a: 8 }, { held: ["a"] });
  assert.deepEqual(gone, []);
  assert.deepEqual(report, { removed: [], needsDecision: [] });
});

test("a preserved worktree with edits is kept and listed", async () => {
  const { report, gone } = await run({ a: 8 }, { dirty: ["a"] });
  assert.deepEqual(gone, []);
  assert.deepEqual(
    report.needsDecision.map((l) => l.path),
    ["a"],
  );
});

test("a dirty verify worktree is removed", async () => {
  const gone: string[] = [];
  const report = await cleanLeftovers([mk("v", "verify-worktree")], {
    ageMs: () => 8 * DAY,
    held: () => false,
    isDirty: async () => true,
    remove: async (l) => void gone.push(l.path),
  });
  assert.deepEqual(gone, ["v"]);
  assert.equal(report.needsDecision.length, 0);
});
