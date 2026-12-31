// The run loop's own steps with the rest faked: their order, when work may start, and where each failure is caught.
import test from "node:test";
import assert from "node:assert/strict";
import type {
  RunOutcome,
  StopReason,
} from "../../../src/domain/outcome/index.ts";
import { RankingError } from "../../../src/domain/rankers/index.ts";
import { HostError } from "../../../src/infrastructure/utils/index.ts";
import type { Next } from "../../../src/orchestration/runner/idle.ts";
import {
  endOnFault,
  onePass,
  recoverPass,
  run,
  startWork,
  takeStock,
  type Pass,
  type Progress,
  type Started,
  type StartWorkDeps,
  type Steps,
  type TakeStockDeps,
  type Track,
} from "../../../src/orchestration/runner/loop.ts";
import {
  FillReadFailed,
  ForgeAuthError,
} from "../../../src/orchestration/runner/outage.ts";
import {
  createSlots,
  type Slots,
} from "../../../src/orchestration/runner/slots.ts";
import { createStop } from "../../../src/orchestration/runner/stop.ts";

const MIN = 60_000;
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const newProgress = (): Progress => ({ inflight: new Set(), sleptMs: 0 });
const pass: Pass = { from: 0, readsWait: false };
const started: Started = { startOver: false, endedBefore: 0 };
const clock = { now: () => 0, wait: async () => {} };
const noIssues: StopReason = { kind: "no-available-issues" };
const working = (slots: Slots) =>
  slots.working.set(1, {
    issue: { number: 1, title: "", labels: [] },
    provider: "codex",
  });

const stock = (overrides: Partial<TakeStockDeps> = {}): TakeStockDeps => ({
  stop: createStop(),
  clock,
  slots: createSlots(),
  loop: { heldByQuota: false },
  finders: { busy: false },
  outage: { retryAt: () => undefined },
  scheduler: { sleepPlan: () => undefined, anyAvailable: () => true },
  stageTimeoutMinutes: 30,
  server: false,
  ...overrides,
});
// Steps that note their names in `calls` and find a run with nothing left to do.
function fakeSteps(overrides: Partial<Steps> = {}) {
  const calls: string[] = [];
  const named: Steps = {
    startUp: async () => {},
    getReady: async () => pass,
    startWork: async () => started,
    takeStock: (...args) => takeStock(stock(), ...args),
    waitOrStop: async (next) => (next.do === "stop" ? next.stop : undefined),
    recoverPass: (_progress, body) => body(),
    endOnFault: (_progress, body) => body(),
    finish: async () => {},
    outcome: (stop, sleptMs) => ({ stop, sleptMs }) as RunOutcome,
    ...overrides,
  };
  const steps = Object.fromEntries(
    Object.entries(named).map(([name, step]) => [
      name,
      (...args: unknown[]) => {
        calls.push(name);
        return (step as (...args: unknown[]) => unknown)(...args);
      },
    ]),
  ) as unknown as Steps;
  return { steps, calls };
}

test("a pass gets ready, starts work, takes stock, then waits or stops", async () => {
  const { steps, calls } = fakeSteps();
  assert.deepEqual(await onePass(steps, "main", newProgress()), noIssues);
  assert.deepEqual(calls, ["getReady", "startWork", "takeStock", "waitOrStop"]);
});

// Work that ends in a microtask queued as startWork returns: after its last line, before its caller goes on.
function endsInTheGap(end: (progress: Progress) => void) {
  const slots = createSlots();
  working(slots);
  const decided: Next[] = [];
  const { steps } = fakeSteps({
    startWork: async (_base, _pass, progress) => {
      const endedBefore = slots.workEnded;
      queueMicrotask(() => {
        slots.working.clear();
        slots.workEnded++;
        end(progress);
      });
      return { startOver: false, endedBefore };
    },
    takeStock: (...args) => takeStock(stock({ slots }), ...args),
    waitOrStop: async (next) => void decided.push(next),
  });
  return { decided, go: () => onePass(steps, "main", newProgress()) };
}

test("work that ends just as startWork returns gives another pass, not a stop", async () => {
  const { decided, go } = endsInTheGap(() => {});
  await go();
  assert.deepEqual(decided, [{ do: "again" }]);
});

test("work that fails just as startWork returns has its failure raised, not a stop", async () => {
  const { decided, go } = endsInTheGap((progress) => {
    progress.failure = { error: new Error("boom") };
  });
  await assert.rejects(go(), /boom/);
  assert.deepEqual(decided, []);
});

test("nothing runs between taking stock and acting on it", async () => {
  const order: string[] = [];
  const { steps } = fakeSteps({
    takeStock: (...args) => {
      queueMicrotask(() => order.push("other work"));
      return takeStock(stock(), ...args);
    },
    waitOrStop: async () => void order.push("acted"),
  });
  await onePass(steps, "main", newProgress());
  await turn();
  assert.deepEqual(order, ["acted", "other work"]);
});

test("a run starts up once, goes on until a pass stops it, then finishes before its outcome", async () => {
  let passes = 0;
  const { steps, calls } = fakeSteps({
    recoverPass: async () => (++passes === 3 ? noIssues : undefined),
  });
  const outcome = await run(steps, "main");
  assert.deepEqual(outcome.stop, noIssues);
  assert.deepEqual(calls, [
    "endOnFault",
    "startUp",
    "recoverPass",
    "recoverPass",
    "recoverPass",
    "finish",
    "outcome",
  ]);
});

test("each pass of a run is a whole pass on the run's base", async () => {
  const bases: string[] = [];
  const { steps } = fakeSteps({
    getReady: async (baseBranch) => {
      bases.push(baseBranch);
      return pass;
    },
    waitOrStop: async () => (bases.length === 2 ? noIssues : undefined),
  });
  await run(steps, "release");
  assert.deepEqual(bases, ["release", "release"]);
});

test("a run that ends on a fault at startup still finishes and gives its outcome", async () => {
  const fault: StopReason = { kind: "host-error", error: new Error("boom") };
  const { steps, calls } = fakeSteps({
    startUp: () => Promise.reject(fault.error),
    endOnFault: (_progress, body) => body().catch(() => fault),
  });
  assert.equal((await run(steps, "main")).stop, fault);
  assert.deepEqual(calls, ["endOnFault", "startUp", "finish", "outcome"]);
});

test("the time slept in any pass reaches the end of the run", async () => {
  let finished: number | undefined;
  const { steps } = fakeSteps({
    waitOrStop: async (_next, _pass, progress) => {
      progress.sleptMs += MIN;
      return progress.sleptMs === 2 * MIN ? noIssues : undefined;
    },
    finish: async (_stop, sleptMs) => void (finished = sleptMs),
  });
  assert.equal((await run(steps, "main")).sleptMs, 2 * MIN);
  assert.equal(finished, 2 * MIN);
});

// `fills` counts the attempts to fill; `failed` lists the reads that failed.
function starting(
  fill: (track: Track) => Promise<void> = async () => {},
  overrides: Partial<StartWorkDeps> = {},
) {
  const seen = { fills: 0, failed: [] as string[] };
  const deps: StartWorkDeps = {
    stop: createStop(),
    clock,
    slots: createSlots(),
    loops: ["implement-review"],
    stageTimeoutMinutes: 30,
    outage: {
      readFailed: async (error) => {
        seen.failed.push(error.key);
        return "backing-off";
      },
    },
    fill: async (_base, track) => {
      seen.fills++;
      await fill(track);
    },
    ...overrides,
  };
  const progress = newProgress();
  return {
    seen,
    deps,
    progress,
    go: (from = pass) => startWork(deps, "main", from, progress),
  };
}

test("work starts while a stage still fits before the deadline", async () => {
  const { seen, go } = starting(undefined, { stop: createStop(30 * MIN) });
  assert.deepEqual(await go(), started);
  assert.equal(seen.fills, 1);
});

test("no work starts past the last moment a stage fits", async () => {
  const { seen, go } = starting(undefined, { stop: createStop(30 * MIN - 1) });
  assert.deepEqual(await go(), started);
  assert.equal(seen.fills, 0);
});

test("work still starts when only a finder session fits before the deadline", async () => {
  const { seen, go } = starting(undefined, {
    loops: ["implement-review", "testing"],
    stageTimeoutMinutes: 180,
    stop: createStop(120 * MIN),
  });
  await go();
  assert.equal(seen.fills, 1);
});

test("no work starts once the run is interrupted", async () => {
  const { seen, deps, go } = starting();
  deps.stop.stopping.abort();
  await go();
  assert.equal(seen.fills, 0);
});

test("no work starts while a read is waiting out its backoff", async () => {
  const { seen, go } = starting();
  await go({ from: 0, readsWait: true });
  assert.equal(seen.fills, 0);
});

test("no work starts once background work has failed", async () => {
  const { seen, progress, go } = starting();
  progress.failure = { error: new Error("boom") };
  await go();
  assert.equal(seen.fills, 0);
});

for (const [answer, startOver] of [
  ["start-over", true],
  ["backing-off", false],
] as const)
  test(`a failed read while filling: ${answer} ${startOver ? "begins the pass again" : "carries on with the pass"}`, async () => {
    const { go } = starting(
      () => Promise.reject(new FillReadFailed("fill base", new Error("502"))),
      { outage: { readFailed: async () => answer } },
    );
    assert.deepEqual(await go(), { startOver, endedBefore: 0 });
  });

test("any other failure while filling is thrown and backs nothing off", async () => {
  const { seen, go } = starting(() => Promise.reject(new Error("boom")));
  await assert.rejects(go(), /boom/);
  assert.deepEqual(seen.failed, []);
});

test("work that ends while filling is counted from before the fill", async () => {
  const { deps, go } = starting(async () => void deps.slots.workEnded++);
  assert.equal((await go()).endedBefore, 0);
});

test("background work is kept in sight until it ends", async () => {
  let end!: () => void;
  const { progress, go } = starting(async (track) =>
    track(new Promise<void>((resolve) => (end = resolve))),
  );
  await go();
  assert.equal(progress.inflight.size, 1);
  end();
  await turn();
  assert.equal(progress.inflight.size, 0);
  assert.equal(progress.failure, undefined);
});

test("the first failure of background work is recorded, never thrown", async () => {
  const { progress, go } = starting(async (track) => {
    track(Promise.reject(new Error("first")));
    track(Promise.reject(new Error("second")));
  });
  assert.deepEqual(await go(), started);
  await Promise.all(progress.inflight);
  assert.match(String(progress.failure?.error), /first/);
  assert.equal(progress.inflight.size, 0);
});

test("taking stock raises a failure background work ended with", () => {
  const progress = newProgress();
  progress.failure = { error: new Error("boom") };
  assert.throws(() => takeStock(stock(), started, pass, progress), /boom/);
});

test("taking stock leaves a failure for the next pass when starting over", () => {
  const progress = newProgress();
  progress.failure = { error: new Error("boom") };
  const again = { startOver: true, endedBefore: 0 };
  assert.equal(takeStock(stock(), again, pass, progress).startOver, true);
  assert.match(String(progress.failure.error), /boom/);
});

test("the view is stale only when work ended since the attempt to start began", () => {
  const slots = createSlots();
  slots.workEnded = 3;
  const stale = (endedBefore: number) =>
    takeStock(
      stock({ slots }),
      { startOver: false, endedBefore },
      pass,
      newProgress(),
    ).stale;
  assert.equal(stale(2), true);
  assert.equal(stale(3), false);
});

const oneWorking = createSlots();
working(oneWorking);
const oneLanding = createSlots();
oneLanding.landing.add(1);
const busyRows: [string, Partial<TakeStockDeps>, boolean][] = [
  ["with an issue working", { slots: oneWorking }, true],
  ["with an issue landing", { slots: oneLanding }, true],
  ["with a finder running", { finders: { busy: true } }, true],
  ["with nothing running", {}, false],
];
for (const [name, overrides, busy] of busyRows)
  test(`a run ${name} is ${busy ? "busy" : "not busy"}`, () => {
    const facts = takeStock(stock(overrides), started, pass, newProgress());
    assert.equal(facts.busy, busy);
  });

test("a retry is looked for from when the pass began", () => {
  const facts = takeStock(
    stock({ outage: { retryAt: (since) => since + MIN } }),
    started,
    { from: 5 * MIN, readsWait: false },
    newProgress(),
  );
  assert.equal(facts.retryAt, 6 * MIN);
});

// Background work that adds more work as it ends, as an issue that goes on to landing does.
function inflight(progress: Progress) {
  const seen = { ended: 0 };
  const add = (more?: () => void) => {
    const kept: Promise<void> = turn().then(() => {
      seen.ended++;
      progress.inflight.delete(kept);
      more?.();
    });
    progress.inflight.add(kept);
  };
  add(() => add());
  return seen;
}
const noDisk = () => Promise.reject(new Error("ENOSPC"));

test("a pass that works gives its own answer", async () => {
  const disk = {
    diskFailure: async () => assert.fail("not asked"),
    recoverDisk: async () => assert.fail("not asked"),
  };
  assert.equal(
    await recoverPass(disk, newProgress(), async () => noIssues),
    noIssues,
  );
});

test("a pass that fails on a full disk goes again once there is space, its failure forgotten", async () => {
  const progress = newProgress();
  progress.failure = { error: new Error("ENOSPC") };
  const disk = {
    diskFailure: async () => true,
    recoverDisk: async () => true,
  };
  assert.equal(await recoverPass(disk, progress, noDisk), undefined);
  assert.equal(progress.failure, undefined);
});

test("interrupted while waiting for space, the run lets running work end and ends interrupted", async () => {
  const progress = newProgress();
  const work = inflight(progress);
  const disk = {
    diskFailure: async () => true,
    recoverDisk: async () => false,
  };
  assert.deepEqual(await recoverPass(disk, progress, noDisk), {
    kind: "interrupted",
  });
  assert.equal(work.ended, 2);
});

test("a pass that fails for another reason passes its failure on", async () => {
  const disk = {
    diskFailure: async () => false,
    recoverDisk: async () => assert.fail("not asked"),
  };
  await assert.rejects(
    recoverPass(disk, newProgress(), () => Promise.reject(new Error("boom"))),
    /boom/,
  );
});

// Ends a run on `error` with work still running; answers what was stopped, and when.
async function faulted(error: Error) {
  const stop = createStop();
  const progress = newProgress();
  const work = inflight(progress);
  let endedAtStop: number | undefined;
  stop.stopping.signal.addEventListener("abort", () => {
    endedAtStop = work.ended;
  });
  let cancelled = false;
  const reason = await endOnFault(
    { stop, scheduler: { stop: () => void (cancelled = true) } },
    progress,
    () => Promise.reject(error),
  );
  return { reason, work, endedAtStop, cancelled };
}

test("a fault stops new work first, lets running work end and gives a host error", async () => {
  const error = new Error("boom");
  const { reason, work, endedAtStop } = await faulted(error);
  assert.deepEqual(reason, { kind: "host-error", error });
  assert.equal(endedAtStop, 0);
  assert.equal(work.ended, 2);
});

for (const [error, cancels] of [
  [new RankingError("bad ranker"), true],
  [new ForgeAuthError("login expired"), true],
  [new HostError("host"), false],
  [new Error("boom"), false],
] as const)
  test(`a ${error.constructor.name} ${cancels ? "also cancels" : "does not cancel"} the running stages`, async () => {
    assert.equal((await faulted(error)).cancelled, cancels);
  });

test("a run that stops by itself is not stopped as a fault", async () => {
  const stop = createStop();
  const scheduler = { stop: () => assert.fail("not a fault") };
  assert.equal(
    await endOnFault({ stop, scheduler }, newProgress(), async () => noIssues),
    noIssues,
  );
  assert.equal(stop.stopping.signal.aborted, false);
});
