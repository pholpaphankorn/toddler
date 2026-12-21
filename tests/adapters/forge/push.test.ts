import test from "node:test";
import assert from "node:assert/strict";
import { deliverPush } from "../../../src/adapters/forge/push.ts";
import {
  candidates,
  type CandidateDeps,
} from "../../../src/orchestration/runner/candidates.ts";

const input = {
  branch: "b",
  sha: "a".repeat(40),
  base: "main",
  issue: 1,
  title: "t",
  body: "",
};
const failing = (message: string) => async () => {
  throw new Error(message);
};
const mismatch = (ref: string) =>
  ` ! [remote rejected] x -> main (failed to update ref)\nerror: cannot lock ref '${ref}': is at ${"b".repeat(40)} but expected ${"c".repeat(40)}`;

test("deliverPush: an old-SHA mismatch on the target ref is a moved base", async () => {
  const delivered = await deliverPush(
    failing(mismatch("refs/heads/main")),
    input,
  );
  assert.equal(delivered.state, "moved");
});

test("deliverPush: a policy refusal or another ref's mismatch stays refused", async () => {
  for (const message of [
    " ! [remote rejected] x -> main (protected branch hook declined)",
    mismatch("refs/heads/other"),
  ])
    assert.equal((await deliverPush(failing(message), input)).state, "refused");
});

test("candidates: a preview closes no issue and writes no state", async () => {
  const job = { number: 1, status: "landed", closePending: true };
  let closed = 0;
  let persisted = 0;
  const deps = {
    config: { landing: "push" },
    forge: {
      closeIssue: () => async () => {
        closed++;
      },
    },
    tracker: { issues: async () => [], blocked: async () => false },
    state: { jobs: { 1: job } },
    persist: () => {
      persisted++;
    },
    working: new Map(),
    landingJobs: new Set(),
    requested: new Map(),
    sweepPending: false,
    forgeRead: (_key: string, call: () => Promise<unknown>) => call(),
    guarded: (_key: string, call: () => Promise<unknown>) => call(),
    backingOff: () => false,
    noteAdults: async () => {},
  } as unknown as CandidateDeps;
  await candidates(deps, true);
  assert.deepEqual([closed, persisted], [0, 0]);
  await candidates(deps);
  assert.deepEqual([closed, persisted], [1, 1]);
});
