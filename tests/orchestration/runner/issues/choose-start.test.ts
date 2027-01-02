// Choosing what starts and starting it: who holds a reservation or a slot, and when it is given back.
import test from "node:test";
import assert from "node:assert/strict";
import { defaults, type Config } from "../../../../src/domain/config/index.ts";
import type { Issue } from "../../../../src/domain/issues/index.ts";
import {
  JobStore,
  type Job,
  type State,
} from "../../../../src/domain/jobs/index.ts";
import { Quotas } from "../../../../src/domain/quota/index.ts";
import { savedPrompt } from "../../../../src/infrastructure/utils/index.ts";
import {
  RankingError,
  type Ranker,
} from "../../../../src/domain/rankers/index.ts";
import type { Timing } from "../../../../src/domain/timing/index.ts";
import {
  Scheduler,
  type Reservation,
} from "../../../../src/orchestration/scheduler/index.ts";
import {
  choose,
  type Picks,
} from "../../../../src/orchestration/runner/issues/choose.ts";
import {
  createIssueRun,
  type IssueParts,
} from "../../../../src/orchestration/runner/issues/record.ts";
import { start } from "../../../../src/orchestration/runner/issues/start.ts";
import type { Landing } from "../../../../src/orchestration/landing/index.ts";
import {
  StageCancelled,
  type StageResult,
} from "../../../../src/orchestration/stage/index.ts";
import type {
  Agents,
  StageCall,
} from "../../../../src/orchestration/runner/agents/index.ts";
import {
  createActivity,
  createControl,
} from "../../../../src/orchestration/runner/control/index.ts";

const MIN = 60_000;
// The stop control of a run whose clock stands at 0.
const controlled = (deadline?: number) =>
  createControl({
    project: {
      config: defaults as Config,
      clock: { now: () => 0, wait: async () => {} },
    },
    terms: { deadline },
  });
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

// The parts choosing and starting use; a test names the ones it scripts.
const issueRun = (parts: object) =>
  createIssueRun({
    project: { config: { stageTimeoutMinutes: 30 } },
    control: controlled(),
    activity: createActivity(),
    store: jobs(),
    ...parts,
  } as unknown as IssueParts);

// Two providers with quota; `asleep` puts both to sleep until the test wakes them.
async function chooser(parts: object = {}, ranker?: Ranker) {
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
  const run = issueRun({ agents: { scheduler }, ...parts });
  const reserved = () =>
    defaults.providers.reduce((sum, name) => sum + scheduler.running(name), 0);
  return { run, quota, reserved };
}

test("each issue chosen to start holds a reservation", async () => {
  const { run, reserved } = await chooser();
  const picks = choose(run, [issue(1), issue(2)]);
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
  const { run, reserved } = await chooser({}, ({ candidates }) => {
    before = reserved();
    if (++asked === 2) throw new RankingError("bad ranker");
    return candidates.map((candidate) => candidate.provider);
  });
  assert.throws(() => choose(run, [issue(1), issue(2)]), RankingError);
  assert.equal(before, 1, "one was taken before it threw");
  assert.equal(reserved(), 0);
});

test("a deadline too close for a stage starts nothing, gives back the reservations and says work waits", async () => {
  const { run, reserved } = await chooser({ control: controlled(29 * MIN) });
  assert.deepEqual(choose(run, [issue(1), issue(2)]), {
    starts: [],
    landing: [],
    waiting: true,
  });
  assert.equal(reserved(), 0);
});

test("a deadline too close for a stage starts no landing either and says it waits", async () => {
  const { run } = await chooser({
    control: controlled(29 * MIN),
    store: jobs({ 1: "approved" }),
  });
  assert.deepEqual(choose(run, [issue(1)]), {
    starts: [],
    landing: [],
    waiting: true,
  });
});

test("a deadline too close for a stage with no work leaves nothing waiting", async () => {
  const { run } = await chooser({ control: controlled(29 * MIN) });
  assert.equal(choose(run, []).waiting, false);
});

test("a stage that ends exactly at the deadline still starts", async () => {
  const { run } = await chooser({ control: controlled(30 * MIN) });
  assert.equal(choose(run, [issue(1)]).starts.length, 1);
});

test("a running finder keeps an issue that must run alone waiting, and not for quota", async () => {
  const { run } = await chooser();
  run.activity.beginFinding("toddler/finder-1");
  const picks = choose(run, [issue(1, [])]);
  assert.deepEqual(picks, { starts: [], landing: [], waiting: true });
  assert.equal(run.heldByQuota, false);
  assert.deepEqual(run.heldIssues, []);
});

test("issues held for quota are remembered until quota is back", async () => {
  const { run, quota } = await chooser();
  quota.asleep = true;
  assert.equal(choose(run, [issue(1), issue(2)]).waiting, true);
  assert.equal(run.heldByQuota, true);
  assert.deepEqual(run.heldIssues, [1, 2]);
  quota.asleep = false;
  choose(run, [issue(1), issue(2)]);
  assert.equal(run.heldByQuota, false);
  assert.deepEqual(run.heldIssues, []);
});

test("a quota wait opens once for each held issue and closes when it is no longer held", async () => {
  const spans: string[] = [];
  const timing: Pick<Timing, "span"> = {
    span: (kind, number) => {
      spans.push(`${kind} #${number} opens`);
      return () => void spans.push(`${kind} #${number} closes`);
    },
  };
  const { run, quota } = await chooser({
    project: { config: { stageTimeoutMinutes: 30 }, timing },
  });
  quota.asleep = true;
  choose(run, [issue(1), issue(2)]);
  choose(run, [issue(1), issue(2)]);
  assert.deepEqual(spans.splice(0), ["wait #1 opens", "wait #2 opens"]);
  choose(run, [issue(2)]);
  assert.deepEqual(spans.splice(0), ["wait #1 closes"]);
  quota.asleep = false;
  choose(run, [issue(2)]);
  assert.deepEqual(spans, ["wait #2 closes"]);
});

test("choosing and starting are one step: slots are taken before anything else can run", async () => {
  const { run, reserved } = await chooser();
  let elsewhere = false;
  queueMicrotask(() => (elsewhere = true));
  const { run: starting } = starter({ activity: run.activity });
  start(starting, choose(run, [issue(1), issue(2)]), base, "sha", () => {});
  assert.equal(elsewhere, false);
  assert.deepEqual(
    run.activity.working.map((item) => item.number),
    [1, 2],
  );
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
// Issue 1 is approved and has no stage left, so its work goes on until `work` ends; `landed` lists what went to landing.
function starter(parts: object = {}) {
  const work = held();
  const landed: number[] = [];
  const run = issueRun({
    store: jobs({ 1: "approved" }),
    workspace: {
      waitForDisk: () => work.promise,
      isDiskFailure: async () => false,
    },
    outage: { guarded: async () => undefined },
    backlog: { finished: () => false, lineage: async () => ({}) },
    landing: landingAs((item) => void landed.push(item.number)),
    ...parts,
  });
  const tracked: Promise<void>[] = [];
  const begin = (chosen: Picks) =>
    start(run, chosen, base, "sha", (promise) => void tracked.push(promise));
  // Work that ends can add a landing, so this waits until none is left.
  const ended = async () => {
    for (const promise of tracked) await promise;
  };
  return { run, work, landed, begin, ended };
}
const landingAs = (land: (item: Issue) => void): Pick<Landing, "land"> => ({
  land: async (item) => {
    land(item);
    return "landed";
  },
});

test("work starts on the base it was chosen from, with the reservation made for it", async () => {
  const calls: StageCall[] = [];
  const agents: Pick<Agents, "stage" | "instructions" | "endStage"> = {
    instructions: async () => savedPrompt(""),
    stage: async (call): Promise<StageResult> => {
      calls.push(call);
      throw new StageCancelled();
    },
    endStage: () => {},
  };
  const { begin, ended } = starter({
    store: jobs(),
    project: {
      config: { stageTimeoutMinutes: 30 },
      git: async (args: string[]) => args.join(" "),
    },
    workspace: { waitForDisk: async () => true },
    outage: {
      guarded: async () => [],
      waitOnline: async () => {},
      tracker: { branch: () => "toddler/issue-1" },
    },
    backlog: { lineage: async () => ({}), jobMade: () => {} },
    agents: { ...agents, scheduler: { refresh: async () => {} } },
  });
  const chosen = picks([1]);
  begin(chosen);
  await ended();
  assert.equal(calls.length, 1);
  const [{ job, reservation: used }] = calls;
  assert.deepEqual(
    [job.number, job.baseBranch, job.baseSha],
    [1, "main", "rev-parse sha"],
  );
  assert.equal(used, chosen.starts[0].reservation);
});

test("an issue already approved goes straight to landing and takes no slot", () => {
  const { run, landed, begin } = starter();
  begin(picks([], [1]));
  assert.deepEqual(landed, [1]);
  assert.equal(run.activity.working.length, 0);
});

test("work that ends approved goes to landing before its slot is free", async () => {
  let slotHeld: boolean | undefined;
  const { run, work, begin, ended } = starter({
    landing: landingAs((item) => {
      slotHeld = run.activity.working.some((one) => one.number === item.number);
    }),
  });
  begin(picks([1]));
  work.end();
  await ended();
  assert.equal(slotHeld, true);
  assert.equal(run.activity.working.length, 0);
  assert.equal(run.activity.ended, 2, "the work, then its landing");
});

const interrupted = controlled();
interrupted.stop();
const notLanded: [string, object][] = [
  ["after an interrupt", { control: interrupted }],
  [
    "once the issue is finished",
    { backlog: { finished: () => true, lineage: async () => ({}) } },
  ],
  ["when it was not approved", { store: jobs({ 1: "review" }) }],
];
for (const [name, overrides] of notLanded)
  test(`work that ends does not go to landing ${name}`, async () => {
    const { run, work, landed, begin, ended } = starter(overrides);
    begin(picks([1]));
    work.end();
    await ended();
    assert.deepEqual(landed, []);
    assert.equal(run.activity.ended, 1);
  });

test("work that fails frees its slot, counts as ended and passes its failure on", async () => {
  const { run, work, landed, begin, ended } = starter();
  begin(picks([1]));
  work.fail(new Error("boom"));
  await assert.rejects(ended(), /boom/);
  assert.equal(run.activity.working.length, 0);
  assert.equal(run.activity.ended, 1);
  assert.deepEqual(landed, []);
});

test("the loop is idle with nothing started, waiting, working or landing", () => {
  assert.equal(starter().begin(picks([])), true);
});

const working = createActivity();
working.beginWork(issue(9));
const landing = createActivity();
landing.beginLanding(9);
const notIdle: [string, Picks, object][] = [
  ["work starts", picks([1]), {}],
  ["a landing starts", picks([], [1]), {}],
  ["ready work waits", { ...picks([]), waiting: true }, {}],
  ["other work is running", picks([]), { activity: working }],
  ["another issue is landing", picks([]), { activity: landing }],
];
for (const [name, chosen, overrides] of notIdle)
  test(`the loop is not idle when ${name}`, () => {
    assert.equal(starter(overrides).begin(chosen), false);
  });
