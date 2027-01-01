// The run loop with the parts it drives faked: the order of its steps, when work may start, and where each failure is caught.
import test from "node:test";
import assert from "node:assert/strict";
import { defaults, type Config } from "../../../../src/domain/config/index.ts";
import type { StopReason } from "../../../../src/domain/outcome/index.ts";
import { RankingError } from "../../../../src/domain/rankers/index.ts";
import { HostError } from "../../../../src/infrastructure/utils/index.ts";
import type { Track } from "../../../../src/orchestration/finders/index.ts";
import {
  createActivity,
  createControl,
  type Terms,
} from "../../../../src/orchestration/runner/control/index.ts";
import { takeStock } from "../../../../src/orchestration/runner/loop/decide-next.ts";
import {
  endOnFault,
  recoverPass,
} from "../../../../src/orchestration/runner/loop/failure-levels.ts";
import type { Pass } from "../../../../src/orchestration/runner/loop/get-ready.ts";
import { createLoop } from "../../../../src/orchestration/runner/loop/index.ts";
import {
  createLoopRun,
  type LoopParts,
  type LoopRun,
} from "../../../../src/orchestration/runner/loop/record.ts";
import {
  startWork,
  type Started,
} from "../../../../src/orchestration/runner/loop/start-work.ts";
import {
  FillReadFailed,
  ForgeAuthError,
  type Outage,
} from "../../../../src/orchestration/runner/outage/index.ts";
import { withConsole } from "../../../capture-console.ts";

const MIN = 60_000;
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const pass: Pass = { from: 0, readsWait: false };
const started: Started = { startOver: false, endedBefore: 0 };
const clock = { now: () => 0, wait: async () => {} };
const noIssues: StopReason = { kind: "no-available-issues" };
const controlled = (terms: Terms = {}) =>
  createControl({ project: { config: defaults as Config, clock }, terms });
const issue = { number: 1, title: "", labels: [] };

// The parts of a run with nothing to do; a test names what it scripts of each.
type Fakes = { [K in keyof LoopParts]?: object };
function fakeParts(fakes: Fakes = {}): LoopParts {
  const parts = {
    project: {
      config: { stageTimeoutMinutes: 30 },
      clock,
      git: async () => "sha",
      ...fakes.project,
    },
    store: { landedThisRun: new Set(), state: { jobs: {} } },
    control: fakes.control ?? controlled(),
    activity: fakes.activity ?? createActivity(),
    outage: {
      forge: { base: async (branch: string) => ({ branch, ref: branch }) },
      begin: () => {},
      read: (_key: string, call: () => Promise<unknown>) => call(),
      waitOnline: async () => {},
      fillBackingOff: () => false,
      retryAt: () => undefined,
      end: () => {},
      report: () => ({}),
      ...fakes.outage,
    },
    workspace: {
      begin: async () => {},
      ready: async () => true,
      cleanLanded: async () => {},
      isDiskFailure: async () => false,
      report: () => ({}),
      ...fakes.workspace,
    },
    agents: {
      scheduler: {
        nextPollAt: () => undefined,
        sleepPlan: () => undefined,
        anyAvailable: () => true,
        stop: () => {},
      },
      report: () => ({
        providers: [],
        slotWaits: [],
        quotas: { loginSleeps: () => [] },
      }),
      ...fakes.agents,
    },
    backlog: {
      branch: "HEAD",
      begin(baseBranch: string) {
        this.branch = baseBranch;
      },
      resume: async () => {},
      end: async () => {},
      report: () => ({}),
      ...fakes.backlog,
    },
    landing: { recheck: async () => {}, uncommitted: new Map() },
    planning: { enabled: false, planFirst: async () => {} },
    issues: {
      begin: () => {},
      fill: async () => true,
      heldByQuota: false,
      end: () => {},
      report: () => ({ quotaHeld: [] }),
      ...fakes.issues,
    },
    finders: {
      startDue: async () => {},
      report: () => ({ roleIssues: new Map() }),
      ...fakes.finders,
    },
  };
  return parts as unknown as LoopParts;
}
const loopRun = (fakes: Fakes = {}): LoopRun => createLoopRun(fakeParts(fakes));
// Names the calls that mark each step, and has the run wait and go again after each of its first `more` passes.
function noted(more = 0, fakes: Fakes = {}) {
  const calls: string[] = [];
  const note = (name: string) => void calls.push(name);
  const parts = fakeParts({
    ...fakes,
    project: { clock: { ...clock, wait: async () => note("wait") } },
    outage: {
      waitOnline: async () => note("getReady"),
      retryAt: () => {
        note("takeStock");
        return more-- > 0 ? MIN : undefined;
      },
      report: () => {
        note("outcome");
        return {};
      },
    },
    issues: {
      begin: () => note("startUp"),
      fill: async () => {
        note("startWork");
        return true;
      },
      end: () => note("finish"),
    },
  });
  return { calls, go: () => createLoop(parts)("main") };
}
const aPass = ["getReady", "startWork", "takeStock"];

test("a pass gets ready, starts work, takes stock, then waits or stops", async () => {
  const { calls, go } = noted(1);
  assert.deepEqual((await go()).stop, noIssues);
  assert.deepEqual(calls, [
    "startUp",
    ...aPass,
    "wait",
    ...aPass,
    "finish",
    "outcome",
  ]);
});

// Runs a loop whose first pass starts work that ends, or fails, so many microtasks after the fill. Over all counts
// the end falls before, inside and after the gap between starting work and taking stock.
async function endsAfter(microtasks: number, failure?: Error) {
  const activity = createActivity();
  let fills = 0;
  let waited = false;
  const parts = fakeParts({
    activity,
    agents: {
      scheduler: {
        nextPollAt: () => void (waited = true),
        sleepPlan: () => undefined,
        anyAvailable: () => true,
      },
    },
    issues: {
      fill: async (_base: unknown, _sha: string, track: Track) => {
        if (fills++) return true;
        const endWork = activity.beginWork(issue);
        track(
          (async () => {
            for (let i = 0; i < microtasks; i++) await undefined;
            endWork();
            if (failure) throw failure;
          })(),
        );
        return false;
      },
    },
  });
  const { stop } = await createLoop(parts)("main");
  return { stop, fills, waited };
}

test("work that ends just as startWork returns gives another pass, not a stop", async () => {
  const waited = new Set<boolean>();
  for (let microtasks = 0; microtasks < 20; microtasks++) {
    const run = await endsAfter(microtasks);
    assert.deepEqual(run.stop, noIssues);
    assert.equal(run.fills, 2, `ended after ${microtasks} microtasks`);
    waited.add(run.waited);
  }
  assert.equal(waited.size, 2, "ends on both sides of taking stock");
});

test("work that fails just as startWork returns has its failure raised, not a stop", async () => {
  const error = new Error("boom");
  const waited = new Set<boolean>();
  for (let microtasks = 0; microtasks < 20; microtasks++) {
    const run = await endsAfter(microtasks, error);
    assert.deepEqual(run.stop, { kind: "host-error", error });
    waited.add(run.waited);
  }
  assert.equal(waited.size, 2, "fails on both sides of taking stock");
});

test("nothing runs between taking stock and acting on it", async () => {
  const order: string[] = [];
  let passes = 0;
  const parts = fakeParts({
    project: {
      clock: { now: () => 0, wait: async () => void order.push("acted") },
    },
    outage: {
      retryAt: () => {
        if (passes++) return undefined;
        queueMicrotask(() => order.push("other work"));
        return MIN;
      },
    },
  });
  await createLoop(parts)("main");
  assert.deepEqual(order, ["acted", "other work"]);
});

test("a run starts up once, goes on until a pass stops it, then finishes before its outcome", async () => {
  const { calls, go } = noted(2);
  assert.deepEqual((await go()).stop, noIssues);
  assert.deepEqual(calls, [
    "startUp",
    ...aPass,
    "wait",
    ...aPass,
    "wait",
    ...aPass,
    "finish",
    "outcome",
  ]);
});

test("each pass of a run is a whole pass on the run's base", async () => {
  const bases: string[] = [];
  const parts = fakeParts({
    outage: {
      forge: {
        base: async (branch: string) => {
          bases.push(branch);
          return { branch, ref: branch };
        },
      },
      retryAt: () => (bases.length < 2 ? MIN : undefined),
    },
  });
  await createLoop(parts)("release");
  assert.deepEqual(bases, ["release", "release"]);
});

test("a run that ends on a fault at startup still finishes and gives its outcome", async () => {
  const error = new Error("boom");
  const { calls, go } = noted(0, {
    workspace: { begin: () => Promise.reject(error) },
  });
  assert.deepEqual((await go()).stop, { kind: "host-error", error });
  assert.deepEqual(calls, ["startUp", "finish", "outcome"]);
});

test("the time slept in any pass reaches the end of the run", async () => {
  let now = 0;
  let finished: number | undefined;
  const parts = fakeParts({
    project: {
      clock: { now: () => now, wait: async (ms: number) => void (now += ms) },
      timing: {
        span: () => () => {},
        record: (_kind: string, _number: unknown, more: { sleptMs: number }) =>
          void (finished = more.sleptMs),
      },
    },
    agents: {
      scheduler: {
        sleepPlan: () =>
          now < 2 * MIN ? { at: now + MIN, detail: "sleeping" } : undefined,
        anyAvailable: () => true,
      },
    },
  });
  const { result } = await withConsole("log", () => createLoop(parts)("main"));
  assert.equal(result.sleptMs, 2 * MIN);
  assert.equal(finished, 2 * MIN);
});

// `fills` counts the attempts to fill; `failed` lists the reads that failed.
function starting(
  fill: (track: Track) => Promise<void> = async () => {},
  {
    terms,
    minutes = 30,
    answer = "backing-off",
  }: {
    terms?: Terms;
    minutes?: number;
    answer?: Awaited<ReturnType<Outage["readFailed"]>>;
  } = {},
) {
  const seen = { fills: 0, failed: [] as string[] };
  const loop = loopRun({
    project: { config: { stageTimeoutMinutes: minutes } },
    control: controlled({ loops: ["implement-review"], ...terms }),
    outage: {
      readFailed: async (error: FillReadFailed) => {
        seen.failed.push(error.key);
        return answer;
      },
    },
    workspace: {
      ready: async () => {
        seen.fills++;
        return true;
      },
    },
    issues: {
      fill: async (_base: unknown, _sha: string, track: Track) => {
        await fill(track);
        return false;
      },
    },
  });
  return { seen, loop, go: (from = pass) => startWork(loop, from) };
}

test("work starts while a stage still fits before the deadline", async () => {
  const { seen, go } = starting(undefined, {
    terms: { deadline: 30 * MIN },
  });
  assert.deepEqual(await go(), started);
  assert.equal(seen.fills, 1);
});

test("no work starts past the last moment a stage fits", async () => {
  const { seen, go } = starting(undefined, {
    terms: { deadline: 30 * MIN - 1 },
  });
  assert.deepEqual(await go(), started);
  assert.equal(seen.fills, 0);
});

test("work still starts when only a finder session fits before the deadline", async () => {
  const { seen, go } = starting(undefined, {
    terms: { loops: ["implement-review", "testing"], deadline: 120 * MIN },
    minutes: 180,
  });
  await go();
  assert.equal(seen.fills, 1);
});

test("no work starts once the run is interrupted", async () => {
  const { seen, loop, go } = starting();
  loop.control.stop();
  await go();
  assert.equal(seen.fills, 0);
});

test("no work starts while a read is waiting out its backoff", async () => {
  const { seen, go } = starting();
  await go({ from: 0, readsWait: true });
  assert.equal(seen.fills, 0);
});

test("no work starts once background work has failed", async () => {
  const { seen, loop, go } = starting();
  loop.failure = { error: new Error("boom") };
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
      { answer },
    );
    assert.deepEqual(await go(), { startOver, endedBefore: 0 });
  });

test("any other failure while filling is thrown and backs nothing off", async () => {
  const { seen, go } = starting(() => Promise.reject(new Error("boom")));
  await assert.rejects(go(), /boom/);
  assert.deepEqual(seen.failed, []);
});

test("work that ends while filling is counted from before the fill", async () => {
  const { loop, go } = starting(async () => loop.activity.beginWork(issue)());
  assert.equal((await go()).endedBefore, 0);
});

test("background work is kept in sight until it ends", async () => {
  let end!: () => void;
  const { loop, go } = starting(async (track) =>
    track(new Promise<void>((resolve) => (end = resolve))),
  );
  await go();
  assert.equal(loop.inflight.size, 1);
  end();
  await turn();
  assert.equal(loop.inflight.size, 0);
  assert.equal(loop.failure, undefined);
});

test("the first failure of background work is recorded, never thrown", async () => {
  const { loop, go } = starting(async (track) => {
    track(Promise.reject(new Error("first")));
    track(Promise.reject(new Error("second")));
  });
  assert.deepEqual(await go(), started);
  await Promise.all(loop.inflight);
  assert.match(String(loop.failure?.error), /first/);
  assert.equal(loop.inflight.size, 0);
});

test("taking stock raises a failure background work ended with", () => {
  const loop = loopRun();
  loop.failure = { error: new Error("boom") };
  assert.throws(() => takeStock(loop, pass, started), /boom/);
});

test("taking stock leaves a failure for the next pass when starting over", () => {
  const loop = loopRun();
  loop.failure = { error: new Error("boom") };
  const again = { startOver: true, endedBefore: 0 };
  assert.equal(takeStock(loop, pass, again).startOver, true);
  assert.match(String(loop.failure.error), /boom/);
});

test("the view is stale only when work ended since the attempt to start began", () => {
  const activity = createActivity();
  for (let i = 0; i < 3; i++) activity.beginWork(issue)();
  const stale = (endedBefore: number) =>
    takeStock(loopRun({ activity }), pass, { startOver: false, endedBefore })
      .stale;
  assert.equal(stale(2), true);
  assert.equal(stale(3), false);
});

const oneWorking = createActivity();
oneWorking.beginWork(issue);
const oneLanding = createActivity();
oneLanding.beginLanding(1);
const oneFinding = createActivity();
oneFinding.beginFinding("toddler/finder-1");
const busyRows: [string, Fakes, boolean][] = [
  ["with an issue working", { activity: oneWorking }, true],
  ["with an issue landing", { activity: oneLanding }, true],
  ["with a finder running", { activity: oneFinding }, true],
  ["with nothing running", {}, false],
];
for (const [name, fakes, busy] of busyRows)
  test(`a run ${name} is ${busy ? "busy" : "not busy"}`, () => {
    assert.equal(takeStock(loopRun(fakes), pass, started).busy, busy);
  });

test("a retry is looked for from when the pass began", () => {
  const loop = loopRun({
    outage: { retryAt: (since: number) => since + MIN },
  });
  const facts = takeStock(loop, { from: 5 * MIN, readsWait: false }, started);
  assert.equal(facts.retryAt, 6 * MIN);
});

// Background work that adds more work as it ends, as an issue that goes on to landing does.
function inflight(loop: LoopRun) {
  const seen = { ended: 0 };
  const add = (more?: () => void) => {
    const kept: Promise<void> = turn().then(() => {
      seen.ended++;
      loop.inflight.delete(kept);
      more?.();
    });
    loop.inflight.add(kept);
  };
  add(() => add());
  return seen;
}
const noDisk = () => Promise.reject(new Error("ENOSPC"));

test("a pass that works gives its own answer", async () => {
  const loop = loopRun({
    workspace: {
      isDiskFailure: async () => assert.fail("not asked"),
      recover: async () => assert.fail("not asked"),
    },
  });
  assert.equal(await recoverPass(loop, async () => noIssues), noIssues);
});

test("a pass that fails on a full disk goes again once there is space, its failure forgotten", async () => {
  const loop = loopRun({
    workspace: { isDiskFailure: async () => true, recover: async () => true },
  });
  loop.failure = { error: new Error("ENOSPC") };
  assert.equal(await recoverPass(loop, noDisk), undefined);
  assert.equal(loop.failure, undefined);
});

test("interrupted while waiting for space, the run lets running work end and ends interrupted", async () => {
  const loop = loopRun({
    workspace: { isDiskFailure: async () => true, recover: async () => false },
  });
  const work = inflight(loop);
  assert.deepEqual(await recoverPass(loop, noDisk), { kind: "interrupted" });
  assert.equal(work.ended, 2);
});

test("a pass that fails for another reason passes its failure on", async () => {
  const loop = loopRun({
    workspace: {
      isDiskFailure: async () => false,
      recover: async () => assert.fail("not asked"),
    },
  });
  await assert.rejects(
    recoverPass(loop, () => Promise.reject(new Error("boom"))),
    /boom/,
  );
});

// Ends a run on `error` with work still running; answers what was stopped, and when.
async function faulted(error: Error) {
  let cancelled = false;
  const loop = loopRun({
    agents: { scheduler: { stop: () => void (cancelled = true) } },
  });
  const work = inflight(loop);
  let endedAtStop: number | undefined;
  loop.control.stopping.addEventListener("abort", () => {
    endedAtStop = work.ended;
  });
  const reason = await endOnFault(loop, () => Promise.reject(error));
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
  const loop = loopRun({
    agents: { scheduler: { stop: () => assert.fail("not a fault") } },
  });
  assert.equal(await endOnFault(loop, async () => noIssues), noIssues);
  assert.equal(loop.control.stopped, false);
});
