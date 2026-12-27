import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaults,
  loadConfig,
  modelsForProvider,
} from "../../../src/domain/config/index.ts";
import { Quotas } from "../../../src/domain/quota/index.ts";
import type { Reading } from "../../../src/domain/quota/reading.ts";
import {
  Scheduler,
  type Clock,
} from "../../../src/orchestration/scheduler/index.ts";
import { planText, previewFill } from "../../../src/entry/cli/index.ts";

const reading = (): Reading => ({
  observedAt: Date.now(),
  allowed: null,
  fiveHour: { remainingPercent: 50, resetsAt: Date.now() / 1000 + 1000 },
  weekly: { remainingPercent: 50, resetsAt: Date.now() / 1000 + 1000 },
  weeklyByModel: {},
});
const issue = (number: number) => ({
  number,
  labels: ["parallel-safe"],
  title: `Issue ${number}`,
});
const testClock = (): Clock => {
  let now = 1_000_000;
  return {
    now: () => now,
    wait: async (ms) => {
      now += ms;
    },
  };
};
const roles = {
  ...defaults.roles,
  implementation: {
    ...defaults.roles.implementation,
    models: {
      codex: ["c1", "c2"],
      claude: ["claude-opus-x", "claude-sonnet-x"],
    },
  },
};

async function setup() {
  const config = { ...defaults, roles, maxParallelIssues: 5 };
  const quotas = new Quotas(config, async () => reading());
  await quotas.refresh();
  const clock = testClock();
  return { quotas, clock, scheduler: new Scheduler({ config, quotas, clock }) };
}

test("config: lists are accepted, bad lists name the setting", () => {
  const root = mkdtempSync(join(tmpdir(), "lists-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    const write = (claude: unknown) =>
      writeFileSync(
        join(root, ".sandcastle/config.json"),
        JSON.stringify({
          repository: "owner/repo",
          roles: { review: { models: { claude } } },
        }),
      );
    write(["m1", "m2"]);
    const config = loadConfig(root);
    assert.deepEqual(config.roles.review.models.claude, ["m1", "m2"]);
    assert.deepEqual(modelsForProvider(config, "claude"), [
      defaults.roles.implementation.models.claude,
      "m1",
      "m2",
      defaults.roles.testing.models.claude as string,
    ]);
    write("single");
    assert.equal(loadConfig(root).roles.review.models.claude, "single");
    for (const bad of [[], ["a", "a"], ["a", 2], [" "]]) {
      write(bad);
      assert.throws(() => loadConfig(root), /roles\.review\.models\.claude/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a sleeping model hands its stages to the next; all sleeping puts the provider to sleep", async () => {
  const { scheduler: s, quotas } = await setup();
  const first = s.pick("implementation", issue(1))!;
  assert.deepEqual([first.provider, first.model], ["codex", "c1"]);
  quotas.putModelToSleep("codex", "c1", "model stop");
  assert.equal(first.signal.aborted, true);
  const second = s.pick("implementation", issue(2))!;
  assert.deepEqual([second.provider, second.model], ["codex", "c2"]);
  quotas.putModelToSleep("codex", "c2", "model stop");
  assert.equal(s.available("codex", "implementation"), false);
  assert.equal(s.pick("implementation", issue(3))!.provider, "claude");
});

test("a usage-limited model is skipped for 30 minutes without a reset time", async () => {
  const { scheduler: s, clock } = await setup();
  s.limitStop("claude", "claude-opus-x", { type: "seven_day_opus" });
  assert.equal(s.modelFor("implementation", "claude"), "claude-sonnet-x");
  await clock.wait(30 * 60_000 + 1);
  await s.refresh();
  assert.equal(s.modelFor("implementation", "claude"), "claude-opus-x");
});

test("plan lists each role's models in order and marks the one in use", async () => {
  const { scheduler: s, quotas } = await setup();
  quotas.putModelToSleep("codex", "c1", "model stop");
  const out = planText(s, previewFill(s, [issue(1)], {}));
  assert.match(out, /implementation codex: c1, c2 \(in use\)/);
  assert.match(out, /review claude: claude-opus-5-5 \(in use\)/);
});
