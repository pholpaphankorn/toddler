// Choosing candidates on its own, with the parts around it faked.
import test from "node:test";
import assert from "node:assert/strict";
import { createBacklog } from "../../../../src/orchestration/runner/backlog/index.ts";

test("candidates: a preview closes no issue and writes no state", async () => {
  const job = { number: 1, status: "landed", closePending: true };
  let closed = 0;
  let persisted = 0;
  const backlog = createBacklog({
    project: { config: { landing: "push" } },
    activity: { isBusy: () => false },
    outage: {
      forge: {
        closeIssue: () => async () => {
          closed++;
        },
      },
      tracker: { issues: async () => [], blocked: async () => false },
      read: (_key: string, call: () => Promise<unknown>) => call(),
      guarded: (_key: string, call: () => Promise<unknown>) => call(),
      backingOff: () => false,
    },
    workspace: { sweepPending: () => false },
    store: {
      state: { jobs: { 1: job } },
      persist: () => {
        persisted++;
      },
    },
  } as unknown as Parameters<typeof createBacklog>[0]);
  await backlog.candidates(true);
  assert.deepEqual([closed, persisted], [0, 0]);
  await backlog.candidates();
  assert.deepEqual([closed, persisted], [1, 1]);
});
