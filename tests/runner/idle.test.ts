import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, type Seams } from "../runner-fixture.ts";
import { fakeClock } from "../fakes.ts";
import { summarize } from "../../src/outcome.ts";

// Intent: every stop reason and exit code of a run with nothing busy stays as it was while the idle decision moves
// into one function (spec 24, item 6). These are the idle cases no earlier run-level test reached or named.
const MIN = 60_000;

// One open issue, and a run whose deadline is `minutes` from the fake clock's now.
function idleRun(seams: Seams = {}, minutes?: number) {
  const clock = fakeClock();
  const h = fixture(
    {},
    {
      clock,
      ...(minutes !== undefined && { deadline: clock.now() + minutes * MIN }),
      ...seams,
    },
  );
  h.tracker.issues = async () => [issue(1)];
  return h;
}
// Every provider stopped by a five-hour window that resets in under 17 minutes: the issue is held and a wake is planned.
const stopped = (h: ReturnType<typeof fixture>) =>
  Object.assign(h.quotas, {
    available: () => false,
    stops: () => [{ kind: "stop", reason: "five-hour window low" }],
  });
// No provider has quota and nothing says when it returns: the issue is held with no wake to plan.
const noQuota = (h: ReturnType<typeof fixture>) =>
  Object.assign(h.quotas, { available: () => false, stops: () => [] });
// A forge call that failed twice: its retry is owed two minutes from now.
const retryOwed = (h: ReturnType<typeof fixture>) => {
  for (let i = 0; i < 2; i++)
    void h.runner.forgeFailed("poll #9", new Error("HTTP 500"));
};

test("past the deadline with an issue held for quota, the run ends waiting on quota, exit 2", async () => {
  // Between the testing session's 90 minutes and the stage's 180 the fill still runs, so it finds the issue held.
  const h = idleRun({ loops: ["implement-review", "testing"] }, 120);
  stopped(h);
  const outcome = await h.runner.run("main");
  assert.deepEqual(outcome.stop, { kind: "waiting-on-quota" });
  assert.deepEqual(outcome.quotaHeld, [1]);
  assert.equal(summarize(outcome).exitCode, 2);
});

test("a quota sleep that would pass the last stage start ends the run waiting on quota, exit 2", async () => {
  // The wake is 17 minutes out; the last stage start is 10 minutes out.
  const h = idleRun({}, 190);
  stopped(h);
  const waits: number[] = [];
  h.clock.wait = async (ms) => void waits.push(ms);
  const outcome = await h.runner.run("main");
  assert.deepEqual(outcome.stop, { kind: "waiting-on-quota" });
  assert.deepEqual(waits, [], "never slept");
  assert.equal(outcome.sleptMs, 0);
  assert.equal(summarize(outcome).exitCode, 2);
});

test("a forge retry due after the last stage start ends the run: waiting on quota with an issue held, exit 2", async () => {
  // The last stage start is one minute out; the retry and the quota wake are both later.
  const h = idleRun({}, 181);
  stopped(h);
  retryOwed(h);
  const waits: number[] = [];
  h.clock.wait = async (ms) => void waits.push(ms);
  const outcome = await h.runner.run("main");
  assert.deepEqual(outcome.stop, { kind: "waiting-on-quota" });
  assert.deepEqual(waits, [], "never waited for the retry");
  assert.equal(summarize(outcome).exitCode, 2);
});

test("a forge retry due after the last stage start ends the run: the deadline with nothing held, exit 0", async () => {
  const h = idleRun({}, 181);
  h.tracker.issues = async () => [];
  retryOwed(h);
  const waits: number[] = [];
  h.clock.wait = async (ms) => void waits.push(ms);
  const outcome = await h.runner.run("main");
  assert.deepEqual(outcome.stop, { kind: "deadline" });
  assert.deepEqual(waits, [], "never waited for the retry");
  assert.equal(summarize(outcome).exitCode, 0);
});

test("no provider has quota and no wake is planned: a host run ends with no provider quota, exit 0", async () => {
  const h = idleRun();
  noQuota(h);
  const outcome = await h.runner.run("main");
  assert.deepEqual(outcome.stop, { kind: "no-provider-quota" });
  assert.deepEqual(outcome.quotaHeld, [1]);
  assert.equal(outcome.sleptMs, 0);
  assert.equal(summarize(outcome).exitCode, 0);
});

test("no provider has quota and no wake is planned: a server run ends waiting on quota, exit 2", async () => {
  const h = idleRun({ server: true });
  noQuota(h);
  const outcome = await h.runner.run("main");
  assert.deepEqual(outcome.stop, { kind: "waiting-on-quota" });
  assert.equal(summarize(outcome).exitCode, 2);
});
