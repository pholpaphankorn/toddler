// Choosing what starts and starting it: who holds a reservation or a slot, and when it is given back.
import test from "node:test";
import assert from "node:assert/strict";
import { defaults } from "../../../src/domain/config/index.ts";
import type { Issue } from "../../../src/domain/issues/index.ts";
import {
  JobStore,
  type Job,
  type State,
} from "../../../src/domain/jobs/index.ts";
import { Quotas } from "../../../src/domain/quota/index.ts";
import {
  RankingError,
  type Ranker,
} from "../../../src/domain/rankers/index.ts";
import type { Timing } from "../../../src/domain/timing/index.ts";
import {
  Scheduler,
  type Reservation,
} from "../../../src/orchestration/scheduler/index.ts";
import {
  choose,
  createIssueLoop,
  start,
  type ChooseDeps,
  type Picks,
  type StartDeps,
} from "../../../src/orchestration/runner/implement-review.ts";
import { createSlots } from "../../../src/orchestration/runner/slots.ts";
import { createStop } from "../../../src/orchestration/runner/stop.ts";

const MIN = 60_000;
const base = { branch: "main", ref: "origin/main" };
const issue = (number: number, labels = ["parallel-safe"]): Issue => ({
  number,
  labels,
  title: `Issue ${number}`,
});
const jobs = (statuses: Record<number, Job["status"]> = {}) =>
  new JobStore(
    {
      repository: "",
      jobs: Object.fromEntries(
        Object.entries(statuses).map(([number, status]) => [
          number,
          { number: +number, status, reviewRounds: 0, mergeFixRounds: 0 },
        ]),
      ),
    } as unknown as State,
    () => {},
  );
// A gate a test opens or breaks, for work that must still be running.
function held() {
  let end!: () => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    end = resolve;
    fail = reject;
  });
  return { promise, end, fail };
}

// Two providers with quota; `asleep` puts both to sleep until the test wakes them.
async function chooser(overrides: Partial<ChooseDeps> = {}, ranker?: Ranker) {
  const quota = { asleep: false };
  const quotas = new Quotas(defaults, async () => ({
    observedAt: Date.now(),
    allowed: null,
    fiveHour: { remainingPercent: 80, resetsAt: Date.now() / 1000 + 3600 },
    weekly: { remainingPercent: 80, resetsAt: Date.now() / 1000 + 3600 },
    weeklyByModel: {},
  }));
  await quotas.refresh();
  const available = quotas.available.bind(quotas);
  quotas.available = (provider, model) =>
    !quota.asleep && available(provider, model);
  const scheduler = new Scheduler({ config: defaults, quotas, ranker });
  const deps: ChooseDeps = {
    scheduler,
    store: jobs(),
    slots: createSlots(),
    finders: { busy: false },
    loop: createIssueLoop(),
    stop: createStop(),
    clock: { now: () => 0, wait: async () => {} },
    stageTimeoutMinutes: 30,
    ...overrides,
  };
  const reserved = () =>
    defaults.providers.reduce((sum, name) => sum + scheduler.running(name), 0);
  return { deps, quota, reserved };
}

test("each issue chosen to start holds a reservation", async () => {
  const { deps, reserved } = await chooser();
  const picks = choose(deps, [issue(1), issue(2)]);
  assert.deepEqual(
    picks.starts.map((pick) => pick.issue.number),
    [1, 2],
  );
  assert.equal(picks.waiting, false);
  assert.equal(reserved(), 2);
});

test("a ranker that throws gives back the reservations already made", async () => {
  let asked = 0;
  let before = 0;
  const { deps, reserved } = await chooser({}, ({ candidates }) => {
    before = reserved();
    if (++asked === 2) throw new RankingError("bad ranker");
    return candidates.map((candidate) => candidate.provider);
  });
  assert.throws(() => choose(deps, [issue(1), issue(2)]), RankingError);
  assert.equal(before, 1, "one was taken before it threw");
  assert.equal(reserved(), 0);
});

test("a deadline too close for a stage starts nothing, gives back the reservations and says work waits", async () => {
  const { deps, reserved } = await chooser({ stop: createStop(29 * MIN) });
  assert.deepEqual(choose(deps, [issue(1), issue(2)]), {
    starts: [],
    landing: [],
    waiting: true,
  });
  assert.equal(reserved(), 0);
});

test("a deadline too close for a stage starts no landing either and says it waits", async () => {
  const { deps } = await chooser({
    stop: createStop(29 * MIN),
    store: jobs({ 1: "approved" }),
  });
  assert.deepEqual(choose(deps, [issue(1)]), {
    starts: [],
    landing: [],
    waiting: true,
  });
});

test("a deadline too close for a stage with no work leaves nothing waiting", async () => {
  const { deps } = await chooser({ stop: createStop(29 * MIN) });
  assert.equal(choose(deps, []).waiting, false);
});

test("a stage that ends exactly at the deadline still starts", async () => {
  const { deps } = await chooser({ stop: createStop(30 * MIN) });
  assert.equal(choose(deps, [issue(1)]).starts.length, 1);
});

test("a running finder keeps an issue that must run alone waiting, and not for quota", async () => {
  const { deps } = await chooser({ finders: { busy: true } });
  const picks = choose(deps, [issue(1, [])]);
  assert.deepEqual(picks, { starts: [], landing: [], waiting: true });
  assert.equal(deps.loop.heldByQuota, false);
  assert.deepEqual(deps.loop.heldIssues, []);
});

test("issues held for quota are remembered until quota is back", async () => {
  const { deps, quota } = await chooser();
  quota.asleep = true;
  assert.equal(choose(deps, [issue(1), issue(2)]).waiting, true);
  assert.equal(deps.loop.heldByQuota, true);
  assert.deepEqual(deps.loop.heldIssues, [1, 2]);
  quota.asleep = false;
  choose(deps, [issue(1), issue(2)]);
  assert.equal(deps.loop.heldByQuota, false);
  assert.deepEqual(deps.loop.heldIssues, []);
});

test("a quota wait opens once for each held issue and closes when it is no longer held", async () => {
  const spans: string[] = [];
  const timing: Pick<Timing, "span"> = {
    span: (kind, number) => {
      spans.push(`${kind} #${number} opens`);
      return () => void spans.push(`${kind} #${number} closes`);
    },
  };
  const { deps, quota } = await chooser({ timing: timing as Timing });
  quota.asleep = true;
  choose(deps, [issue(1), issue(2)]);
  choose(deps, [issue(1), issue(2)]);
  assert.deepEqual(spans.splice(0), ["wait #1 opens", "wait #2 opens"]);
  choose(deps, [issue(2)]);
  assert.deepEqual(spans.splice(0), ["wait #1 closes"]);
  quota.asleep = false;
  choose(deps, [issue(2)]);
  assert.deepEqual(spans, ["wait #2 closes"]);
});

test("choosing and starting are one step: slots are taken before anything else can run", async () => {
  const { deps, reserved } = await chooser();
  let elsewhere = false;
  queueMicrotask(() => (elsewhere = true));
  const { deps: starting } = starter({ slots: deps.slots });
  start(starting, choose(deps, [issue(1), issue(2)]), base, "sha", () => {});
  assert.equal(elsewhere, false);
  assert.deepEqual([...deps.slots.working.keys()], [1, 2]);
  assert.equal(reserved(), 2);
});

function reservation(): Reservation {
  return {
    provider: "codex",
    model: "m",
    signal: new AbortController().signal,
    release: () => {},
  };
}
const picks = (starts: number[], landing: number[] = []): Picks => ({
  starts: starts.map((number, at) => ({
    at,
    issue: issue(number),
    role: "implementation",
    stage: "implementation",
    reservation: reservation(),
  })),
  landing: landing.map((number) => issue(number)),
  waiting: false,
});
// Work goes on until `work` ends; `landed` lists what went to landing.
function starter(overrides: Partial<StartDeps> = {}) {
  const work = held();
  const landed: number[] = [];
  const deps: StartDeps = {
    slots: createSlots(),
    store: jobs({ 1: "approved" }),
    stop: createStop(),
    finished: () => false,
    work: () => work.promise,
    land: async (item) => {
      landed.push(item.number);
      return "landed";
    },
    ...overrides,
  };
  const tracked: Promise<void>[] = [];
  const begin = (chosen: Picks) =>
    start(deps, chosen, base, "sha", (promise) => void tracked.push(promise));
  return { deps, work, landed, begin, ended: () => Promise.all(tracked) };
}

test("work starts on the base it was chosen from, with the reservation made for it", () => {
  const calls: unknown[][] = [];
  const { begin } = starter({
    work: async (...args) => void calls.push(args),
  });
  const chosen = picks([1]);
  begin(chosen);
  const [{ issue: item, reservation: first }] = chosen.starts;
  assert.deepEqual(calls, [[item, "main", "sha", first]]);
});

test("an issue already approved goes straight to landing and takes no slot", () => {
  const { deps, landed, begin } = starter();
  begin(picks([], [1]));
  assert.deepEqual(landed, [1]);
  assert.equal(deps.slots.working.size, 0);
});

test("work that ends approved goes to landing before its slot is free", async () => {
  let slotHeld: boolean | undefined;
  const { deps, work, begin, ended } = starter({
    land: async (item) => {
      slotHeld = deps.slots.working.has(item.number);
      return "landed";
    },
  });
  begin(picks([1]));
  work.end();
  await ended();
  assert.equal(slotHeld, true);
  assert.equal(deps.slots.working.size, 0);
  assert.equal(deps.slots.workEnded, 1);
});

const interruptedStop = createStop();
interruptedStop.stopping.abort();
const notLanded: [string, Partial<StartDeps>][] = [
  ["after an interrupt", { stop: interruptedStop }],
  ["once the issue is finished", { finished: () => true }],
  ["when it was not approved", { store: jobs({ 1: "review" }) }],
];
for (const [name, overrides] of notLanded)
  test(`work that ends does not go to landing ${name}`, async () => {
    const { deps, work, landed, begin, ended } = starter(overrides);
    begin(picks([1]));
    work.end();
    await ended();
    assert.deepEqual(landed, []);
    assert.equal(deps.slots.workEnded, 1);
  });

test("work that fails frees its slot, counts as ended and passes its failure on", async () => {
  const { deps, work, landed, begin, ended } = starter();
  begin(picks([1]));
  work.fail(new Error("boom"));
  await assert.rejects(ended(), /boom/);
  assert.equal(deps.slots.working.size, 0);
  assert.equal(deps.slots.workEnded, 1);
  assert.deepEqual(landed, []);
});

test("the loop is idle with nothing started, waiting, working or landing", () => {
  assert.equal(starter().begin(picks([])), true);
});

const working = createSlots();
working.working.set(9, { issue: issue(9), provider: "codex" });
const landing = createSlots();
landing.landing.add(9);
const notIdle: [string, Picks, Partial<StartDeps>][] = [
  ["work starts", picks([1]), {}],
  ["a landing starts", picks([], [1]), {}],
  ["ready work waits", { ...picks([]), waiting: true }, {}],
  ["other work is running", picks([]), { slots: working }],
  ["another issue is landing", picks([]), { slots: landing }],
];
for (const [name, chosen, overrides] of notIdle)
  test(`the loop is not idle when ${name}`, () => {
    assert.equal(starter(overrides).begin(chosen), false);
  });
