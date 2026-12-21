import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults } from "../../../src/domain/config/index.ts";
import { Quotas } from "../../../src/domain/quota/index.ts";
import { Scheduler } from "../../../src/orchestration/scheduler/index.ts";
import {
  planJson,
  planText,
  previewFill,
} from "../../../src/entry/cli/index.ts";
import { planTiming } from "../../../src/orchestration/estimates/plan-estimates.ts";
import { estimateAdults } from "../../../src/domain/timing/adult-estimate.ts";
import { backtest, modelScorer } from "../../../src/domain/timing/backtest.ts";
import { finishedIssues } from "../../../src/domain/timing/similar.ts";

const NOW = Math.floor(Date.now() / 3_600_000) * 3_600_000;
const MIN = 60_000;

// Twelve finished issues that each took exactly 30 minutes, so the median is the best guess.
function fixture() {
  const lines: object[] = [];
  for (let n = 1; n <= 12; n++) {
    lines.push(
      {
        event: "picked",
        issue: n,
        at: 0,
        issueText: `Parser fix ${n}\nrepair area${n % 3} only`,
      },
      { event: "stage-start", issue: n, at: 0, provider: "codex" },
      { event: "stage-end", issue: n, at: 30 * MIN },
      { event: "landed", issue: n, at: 30 * MIN },
    );
  }
  const path = join(mkdtempSync(join(tmpdir(), "plan-est-")), "timing.jsonl");
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return finishedIssues(path);
}

async function setup() {
  const config = { ...defaults, maxParallelIssues: 2 };
  const quotas = new Quotas(config, async () => ({
    observedAt: Date.now(),
    allowed: null,
    fiveHour: { remainingPercent: 90, resetsAt: NOW / 1000 + 3600 },
    weekly: { remainingPercent: 90, resetsAt: NOW / 1000 + 3600 },
    weeklyByModel: {},
  }));
  await quotas.refresh();
  return new Scheduler({
    config,
    quotas,
    clock: { now: () => NOW, wait: async () => {} },
  });
}

test("plan shows each estimate and the night forecast, in text and JSON", async () => {
  const scheduler = await setup();
  const finished = fixture();
  const open = [
    {
      number: 20,
      labels: ["parallel-safe"],
      title: "Parser fix",
      body: "repair area1",
    },
  ];
  const timing = planTiming({
    scheduler,
    issues: open,
    blockedBy: new Map(),
    open: [20, 30],
    startable: new Set([20]),
    finished,
    pooled: [],
    backtest: await backtest(finished, modelScorer()),
  });
  const adults = estimateAdults([30], new Map([[20, [30]]]), []);
  const pass = previewFill(scheduler, [], {});
  const text = planText(scheduler, pass, adults, timing);
  const json = JSON.parse(
    JSON.stringify(planJson(scheduler, pass, adults, timing)),
  );

  assert.equal(timing.estimates.length, 1);
  assert.deepEqual(json.estimates, [
    {
      issue: 20,
      p50Minutes: 30,
      p85Minutes: 30,
      basis: "median",
      lowConfidence: false,
      neighbours: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      scorer: "model",
      rubricVersion: "3",
    },
  ]);
  assert.deepEqual(json.tonight.queued, [20]);
  assert.equal(json.tonight.p50.ms, NOW + 30 * MIN);
  assert.equal(json.tonight.p85.ms, NOW + 30 * MIN);

  const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
  assert.match(
    text,
    /\nEstimates\n {2}#20: median 30 min, 85th percentile 30 min \(median\); rests on #/,
  );
  assert.match(text, /\nTonight\n {2}1 issue queued\n/);
  assert.ok(text.includes(`finish at the median: ${hhmm(NOW + 30 * MIN)}`));
  assert.ok(
    text.includes(`finish at the 85th percentile: ${hhmm(NOW + 30 * MIN)}`),
  );
  // Adult issues keep their line with no time.
  assert.ok(text.includes("#30: waits on a person; blocks #20"));
  assert.equal(json.adults[0].minutes, undefined);
});

test("with no history, plan says there is nothing to estimate or forecast", async () => {
  const scheduler = await setup();
  const timing = planTiming({
    scheduler,
    issues: [{ number: 1, labels: [], title: "New" }],
    blockedBy: new Map(),
    open: [1],
    startable: new Set([1]),
    finished: [],
    pooled: [],
    backtest: await backtest([], modelScorer()),
  });
  const text = planText(scheduler, previewFill(scheduler, [], {}), [], timing);
  assert.match(text, /Estimates\n {2}none\n\nTonight\n {2}nothing to forecast/);
  assert.equal(
    planJson(scheduler, previewFill(scheduler, [], {}), [], timing).tonight
      ?.p50,
    null,
  );
});

const parserIssue = (number: number) => ({
  number,
  labels: [] as string[],
  title: "Parser fix",
  body: "repair area1",
});

test("an issue blocked by an adult issue is estimated but left out of tonight", async () => {
  const scheduler = await setup();
  const finished = fixture();
  const timing = planTiming({
    scheduler,
    issues: [parserIssue(20), parserIssue(21), parserIssue(22)],
    // 20 waits on an open adult issue; 21 waits on 20; 22 is free.
    blockedBy: new Map([
      [20, [30]],
      [21, [20]],
    ]),
    open: [20, 21, 22, 30],
    startable: new Set([22]),
    finished,
    pooled: [],
    backtest: await backtest(finished, modelScorer()),
  });
  assert.deepEqual(
    timing.estimates.map((e) => e.issue),
    [20, 21, 22],
  );
  assert.deepEqual(timing.tonight.queued, [22]);
  assert.equal(timing.tonight.p50?.ms, NOW + 30 * MIN);
});

test("a blocker queued tonight keeps its dependant in the forecast, in sequence", async () => {
  const scheduler = await setup();
  const finished = fixture();
  const timing = planTiming({
    scheduler,
    issues: [parserIssue(20), parserIssue(21)],
    blockedBy: new Map([[21, [20]]]),
    open: [20, 21],
    startable: new Set([20]),
    finished,
    pooled: [],
    backtest: await backtest(finished, modelScorer()),
  });
  assert.deepEqual(timing.tonight.queued, [20, 21]);
  assert.equal(timing.tonight.p50?.ms, NOW + 60 * MIN);
});

test("a similar-basis estimate with little history is marked low confidence and rests on its neighbours", async () => {
  const scheduler = await setup();
  const finished = fixture().slice(0, 3);
  const timing = planTiming({
    scheduler,
    issues: [parserIssue(20)],
    blockedBy: new Map(),
    open: [20],
    startable: new Set([20]),
    finished,
    pooled: [],
    backtest: await backtest([], modelScorer()),
  });
  const [e] = timing.estimates;
  assert.equal(e.basis, "similar");
  assert.equal(e.lowConfidence, true);
  assert.deepEqual(e.neighbours, [1]);
  const text = planText(scheduler, previewFill(scheduler, [], {}), [], timing);
  assert.match(text, /\(similar, low confidence\); rests on #1\n/);
});
