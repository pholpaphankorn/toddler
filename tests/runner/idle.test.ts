import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, type Seams } from "../runner-fixture.ts";
import { fakeClock } from "../fakes.ts";
import { withConsole } from "../capture-console.ts";
import { summarize } from "../../src/outcome.ts";
import {
  idleDecision,
  type IdleDecision,
  type IdleFacts,
} from "../../src/runner/idle.ts";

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

test("a server run that would sleep says when it would wake, once, and ends", async () => {
  const h = idleRun({ server: true });
  stopped(h);
  const { lines } = await withConsole("log", () => h.runner.run("main"));
  assert.deepEqual(
    lines.filter((line) => line.startsWith("[run] ")).map(shape),
    [
      "[run] not sleeping (server mode); would wake until HH:MM (codex: reset HH:MM; claude: reset HH:MM)",
    ],
  );
});
// Clock times in a log line depend on when the test runs.
const shape = (line: string) => line.replace(/\d\d:\d\d/g, "HH:MM");

// The bug this pins: the fill read #2 as blocked, #1 landed before that pass ended, and the run called itself idle.
test("an issue whose blocker lands while the fill pass reads the backlog still starts in the same run", async () => {
  let entered!: () => void;
  let release!: () => void;
  let ended!: () => void;
  const landingEntered = new Promise<void>((resolve) => (entered = resolve));
  const landingReleased = new Promise<void>((resolve) => (release = resolve));
  const landingEnded = new Promise<void>((resolve) => (ended = resolve));
  const h = fixture(
    { forge: "none", landing: "request" },
    {
      landing: {
        land: (land) => async (item, signal) => {
          if (item.number !== 1) return land(item, signal);
          entered();
          await landingReleased;
          try {
            return await land(item, signal);
          } finally {
            ended();
          }
        },
      },
    },
  );
  h.tracker.issues = async () => [issue(1), issue(2)];
  // A pass reads its base and then asks whether #2 is blocked twice, for the format check and for the fill.
  let asks = 0;
  let asksInTheStalePass: number | undefined;
  let landing: "waiting" | "under way" | "ended" = "waiting";
  const base = h.forge.base;
  h.forge.base = async (...args) => {
    // The landing reads the base too; only a pass's own read starts a new count.
    if (landing !== "under way") {
      if (landing === "ended") asksInTheStalePass ??= asks;
      asks = 0;
    }
    return base(...args);
  };
  h.tracker.blocked = async (item, landed) => {
    if (item.number !== 2) return false;
    const answer = !landed!(1);
    asks++;
    // The fill has its answer; #1 now lands in full before that pass ends.
    if (asks === 2 && h.state.jobs[1] && landing === "waiting") {
      landing = "under way";
      await landingEntered;
      release();
      await landingEnded;
      await new Promise((resolve) => setImmediate(resolve));
      landing = "ended";
    }
    return answer;
  };
  const outcome = await h.runner.run("main");
  assert.deepEqual(outcome.landed, [1, 2]);
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
  assert.equal(
    asksInTheStalePass,
    2,
    "the blocker landed after the pass's last read of the backlog",
  );
});

// The rows below were written from the run-level stop tests: each names the run-level case it stands for.
const idle: IdleFacts = {
  interrupted: false,
  pastDeadline: false,
  lastStart: Infinity,
  heldByQuota: false,
  server: false,
  anyAvailable: true,
};
const quotaSleep = {
  at: 17 * MIN,
  detail: "sleeping until 03:17 (codex: reset 03:16; claude: reset 03:16)",
};
const held = { heldByQuota: true, anyAvailable: false, quotaSleep };
const stop = (kind: string) => ({ do: "stop", stop: { kind } });
const rows: [string, Partial<IdleFacts>, unknown][] = [
  ["an interrupt ends the run", { interrupted: true }, stop("interrupted")],
  [
    "an interrupt comes before the deadline and a quota hold",
    { interrupted: true, pastDeadline: true, ...held },
    stop("interrupted"),
  ],
  [
    "past the deadline with nothing held: the deadline",
    { pastDeadline: true },
    stop("deadline"),
  ],
  [
    "past the deadline with an issue held: waiting on quota",
    { pastDeadline: true, ...held },
    stop("waiting-on-quota"),
  ],
  [
    "a forge retry is owed: wait for it quietly",
    { retryAt: 2 * MIN },
    { do: "wait", until: 2 * MIN },
  ],
  [
    "a forge retry is owed in server mode with nothing held: wait for it",
    { retryAt: 2 * MIN, server: true },
    { do: "wait", until: 2 * MIN },
  ],
  [
    "a forge retry before the quota wake: wait for the retry",
    { retryAt: 2 * MIN, ...held },
    { do: "wait", until: 2 * MIN },
  ],
  [
    "a quota wake before the forge retry: wait for the wake",
    { retryAt: 30 * MIN, ...held },
    { do: "wait", until: 17 * MIN },
  ],
  [
    "a forge retry and a quota hold in server mode: waiting on quota",
    { retryAt: 2 * MIN, server: true, ...held },
    stop("waiting-on-quota"),
  ],
  [
    "a forge retry due after the last stage start with an issue held: waiting on quota",
    { retryAt: 2 * MIN, lastStart: MIN, ...held },
    stop("waiting-on-quota"),
  ],
  [
    "a forge retry due after the last stage start with nothing held: the deadline",
    { retryAt: 2 * MIN, lastStart: MIN },
    stop("deadline"),
  ],
  [
    "a forge retry due exactly at the last stage start: wait for it",
    { retryAt: 2 * MIN, lastStart: 2 * MIN },
    { do: "wait", until: 2 * MIN },
  ],
  [
    "nothing held and a provider has quota: no available issues",
    {},
    stop("no-available-issues"),
  ],
  [
    "no provider has quota and no wake is known, on a host: no provider quota",
    { heldByQuota: true, anyAvailable: false },
    stop("no-provider-quota"),
  ],
  [
    "no provider has quota and no wake is known, in server mode: waiting on quota",
    { heldByQuota: true, anyAvailable: false, server: true },
    stop("waiting-on-quota"),
  ],
  [
    "a quota wake in server mode: say when it would wake and end waiting on quota",
    { server: true, ...held },
    {
      ...stop("waiting-on-quota"),
      say: "[run] not sleeping (server mode); would wake until 03:17 (codex: reset 03:16; claude: reset 03:16)",
    },
  ],
  [
    "a quota wake after the last stage start: waiting on quota",
    { lastStart: 10 * MIN, ...held },
    stop("waiting-on-quota"),
  ],
  [
    "a quota wake exactly at the last stage start: sleep",
    { lastStart: 17 * MIN, ...held },
    { do: "sleep", until: 17 * MIN, detail: quotaSleep.detail },
  ],
  [
    "a quota wake with no deadline: sleep until it",
    held,
    { do: "sleep", until: 17 * MIN, detail: quotaSleep.detail },
  ],
];
for (const [name, facts, expected] of rows)
  test(`idle decision: ${name}`, () => {
    const decision: IdleDecision = idleDecision({ ...idle, ...facts });
    assert.deepEqual(decision, expected);
  });
