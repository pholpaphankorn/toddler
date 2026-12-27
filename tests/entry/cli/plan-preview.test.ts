import test from "node:test";
import assert from "node:assert/strict";
import {
  defaults,
  modelList,
  type Provider,
} from "../../../src/domain/config/index.ts";
import { Quotas } from "../../../src/domain/quota/index.ts";
import type { ReadUsage, Reading } from "../../../src/domain/quota/reading.ts";
import {
  Scheduler,
  type Clock,
} from "../../../src/orchestration/scheduler/index.ts";
import {
  planJson,
  planText,
  previewFill,
} from "../../../src/entry/cli/index.ts";
import type { Job } from "../../../src/domain/jobs/index.ts";

// Top of the current hour: real enough for reading validation, round enough to print.
const NOW = Math.floor(Date.now() / 3_600_000) * 3_600_000;
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const R = hhmm(NOW + 3_600_000);
const RECHECK = hhmm(NOW + 1_800_000);
const RESET = NOW / 1000 + 3600;
const clock: Clock = { now: () => NOW, wait: async () => {} };
const reading = ({
  fiveHour = 50,
  weekly = 50,
  allowed = null as boolean | null,
} = {}): Reading => ({
  observedAt: Date.now(),
  allowed,
  fiveHour: { remainingPercent: fiveHour, resetsAt: RESET },
  weekly: { remainingPercent: weekly, resetsAt: RESET },
  weeklyByModel: {},
});
const issue = (number: number, labels: string[] = []) => ({
  number,
  labels,
  title: `Issue ${number}`,
});
const safe = (number: number) => issue(number, ["parallel-safe"]);

async function setup(
  readings: Partial<Record<Provider, Reading | Error>> = {},
  overrides: Partial<typeof defaults> = {},
) {
  const config = { ...defaults, maxParallelIssues: 2, ...overrides };
  const read: ReadUsage = async (provider) => {
    const r = readings[provider] ?? reading();
    if (r instanceof Error) throw r;
    return r;
  };
  const quotas = new Quotas(config, read);
  await quotas.refresh();
  const scheduler = new Scheduler({ config, quotas, clock });
  return { scheduler, quotas, config };
}
const text = (
  scheduler: Scheduler,
  issues: ReturnType<typeof issue>[],
  jobs = {},
) => planText(scheduler, previewFill(scheduler, issues, jobs));

test("plan text: healthy providers, free slots and a would-sleep no", async () => {
  const { scheduler } = await setup();
  assert.equal(
    text(scheduler, [safe(1), safe(2), safe(3)]),
    `Providers
  codex: 5h 50% left (resets ${R}), weekly 50% left (resets ${R}), running 0
  claude: 5h 50% left (resets ${R}), weekly 50% left (resets ${R}), running 0

Models (in preference order)
  implementation codex: ${defaults.roles.implementation.models.codex} (in use)
  implementation claude: ${defaults.roles.implementation.models.claude} (in use)
  review codex: ${defaults.roles.review.models.codex} (in use)
  review claude: ${defaults.roles.review.models.claude} (in use)
  testing codex: ${defaults.roles.testing.models.codex} (in use)
  testing claude: ${defaults.roles.testing.models.claude} (in use)
  planning codex: ${defaults.roles.planning.models.codex} (in use)
  planning claude: ${defaults.roles.planning.models.claude} (in use)
  security codex: ${defaults.roles.security.models.codex} (in use)
  security claude: ${defaults.roles.security.models.claude} (in use)
  refactoring codex: ${defaults.roles.refactoring.models.codex} (in use)
  refactoring claude: ${defaults.roles.refactoring.models.claude} (in use)

Slots
  0 of 2 free (held by #1, #2)

Next stages (ranking: balanced)
  #1 Issue 1: implementation → codex (${defaults.roles.implementation.models.codex})
  #2 Issue 2: implementation → codex (${defaults.roles.implementation.models.codex})
  #3 Issue 3: implementation — not started: no free slot

Would sleep: no`,
  );
});

test("plan text: a non-parallel-safe issue waits", async () => {
  const { scheduler } = await setup();
  const out = text(scheduler, [safe(1), issue(2)]);
  assert.match(
    out,
    /#2 Issue 2: implementation — waits: not parallel-safe, #1 running/,
  );
  assert.match(out, /1 of 2 free \(held by #1\)/);
});

test("plan text: each sleep kind with its wake line, and would sleep", async () => {
  const { scheduler, quotas } = await setup({
    codex: reading({ fiveHour: 3 }),
    claude: new Error("boom"),
  });
  // A limit on top of the failed read.
  scheduler.limitStop("codex", defaults.roles.implementation.models.codex, {
    type: "five_hour",
    resetsAt: RESET * 1000,
  });
  const out = text(scheduler, [safe(1)]);
  assert.match(
    out,
    new RegExp(
      `codex sleeping: fiveHour remaining 3% \\(sleep at 5%\\); wakes when a reading is above 5% \\(resets ${R}\\)`,
    ),
  );
  assert.match(
    out,
    /claude sleeping: subscription usage could not be verified: boom \(run doctor for details\); recheck on next read/,
  );
  assert.match(
    out,
    /#1 Issue 1: implementation — codex sleeping for .*, claude sleeping for /,
  );
  assert.match(out, new RegExp(`Would sleep until ${RECHECK} \\(`));
  assert.match(out, /claude: usage could not be verified, recheck/);
});

test("plan text: limit failure is held until its time; ordinary usage lifts on a reading", async () => {
  const { scheduler } = await setup({ codex: reading({ allowed: false }) });
  const model = defaults.roles.implementation.models.claude;
  scheduler.limitStop("claude", model, { resetsAt: RESET * 1000 });
  const out = text(scheduler, []);
  assert.match(
    out,
    new RegExp(`claude sleeping: .*held until ${R}; held until ${R}`),
  );
  assert.match(
    out,
    /codex sleeping: provider reports ordinary usage not allowed; wakes when a reading allows it; recheck on next read/,
  );
});

test("a resumed review job previews the review stage and round; reservations are released", async () => {
  const { scheduler } = await setup();
  const jobs = {
    5: { number: 5, status: "review", reviewRounds: 2 } as Job,
  };
  const pass = previewFill(scheduler, [issue(5)], jobs);
  assert.match(planText(scheduler, pass), /#5 Issue 5: review \(round 2\) → /);
  for (const provider of defaults.providers)
    assert.equal(scheduler.running(provider), 0);
});

test("--json shape", async () => {
  const { scheduler } = await setup();
  const json = planJson(scheduler, previewFill(scheduler, [issue(1)], {}));
  assert.deepEqual(Object.keys(json), [
    "quotas",
    "unavailable",
    "unavailableModels",
    "next",
  ]);
  assert.deepEqual(json.next, [
    {
      issue: 1,
      title: "Issue 1",
      stage: "implementation",
      provider: "codex",
      model: defaults.roles.implementation.models.codex,
    },
  ]);
});

test("--json lists providers in the order their reads finished", async () => {
  const config = { ...defaults };
  assert.deepEqual(config.providers, ["codex", "claude"]);
  let releaseCodex!: () => void;
  const claudeRead = new Promise<void>((resolve) => {
    releaseCodex = resolve;
  });
  const read: ReadUsage = async (provider) => {
    if (provider === "codex") await claudeRead;
    else releaseCodex();
    return reading({ allowed: false });
  };
  const model = (provider: Provider) =>
    modelList(config.roles.implementation.models[provider])[0];
  const quotas = new Quotas(config, read, [
    ({ provider }) => [{ model: model(provider), reason: `${provider} model` }],
  ]);
  await quotas.refresh();
  const scheduler = new Scheduler({ config, quotas, clock });
  const json = planJson(scheduler, previewFill(scheduler, [], {}));
  const keys = ["claude", "codex"];
  assert.deepEqual(Object.keys(json.quotas), keys);
  assert.deepEqual(Object.keys(json.unavailable), keys);
  assert.deepEqual(Object.keys(json.unavailableModels), keys);
});
