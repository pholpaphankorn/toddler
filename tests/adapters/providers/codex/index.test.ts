import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { weeklyLeft } from "../../../../src/domain/quota/reading.ts";
import type { LimitSignal } from "../../../../src/adapters/providers/adapter.ts";
const now = Date.now();
const dir = fileURLToPath(
  new URL("../../../fixtures/limits/", import.meta.url),
);
const local = (a: number[]) =>
  new Date(a[0], a[1] - 1, a[2], a[3], a[4]).getTime();
import { codexAdapter } from "../../../../src/adapters/providers/codex/index.ts";
import { codexUsage } from "../../../../src/adapters/providers/codex/usage.ts";
const codex = codexAdapter(async () => "fake-auth");
test("Codex identifies windows and per-model weekly buckets", () => {
  const weekly = { windowDurationMins: 10080, usedPercent: 25, resetsAt: null };
  const reading = codexUsage(
    {
      rateLimitsByLimitId: {
        codex: { primary: weekly },
        other: {
          normalModelSlug: "GPT-X",
          secondary: { ...weekly, usedPercent: 90 },
        },
        empty: { normalModelSlug: "ignored" },
      },
    },
    now,
  );
  assert.equal(reading.fiveHour, null);
  assert.equal(reading.weekly?.remainingPercent, 75);
  assert.equal(weeklyLeft(reading, "gpt-x", "codex"), 10);
  assert.equal(weeklyLeft(reading, "gpt-x-extra", "codex"), 75);
  assert.deepEqual(
    codexUsage({ rateLimits: { limitId: "codex" } }, now).weekly,
    null,
  );
  assert.throws(() => codexUsage({}, now));
});
test("codexUsage reads ordinaryUsageAllowed; missing and Claude give null", () => {
  const bucket = {
    codex: {
      primary: { windowDurationMins: 300, usedPercent: 1, resetsAt: null },
    },
  };
  const read = (extra: object) =>
    codexUsage({ rateLimitsByLimitId: bucket, ...extra }, now).allowed;
  assert.equal(read({ ordinaryUsageAllowed: true }), true);
  assert.equal(read({ ordinaryUsageAllowed: false }), false);
  assert.equal(read({ ordinaryUsageAllowed: null }), null);
  assert.equal(read({}), null);
});
for (const name of readdirSync(dir).filter((name) =>
  name.startsWith("codex"),
)) {
  test(`limit recogniser: ${name}`, () => {
    const fixture = JSON.parse(readFileSync(join(dir, name), "utf8"));
    assert.match(fixture.note, /source reading/);
    const now = fixture.now ? local(fixture.now) : Date.now();
    const found = fixture.lines
      .map((line: unknown) => codex.limitSignal(JSON.stringify(line), now))
      .filter(Boolean) as LimitSignal[];
    const { expect } = fixture;
    if (!expect) return assert.deepEqual(found, []);
    assert.ok(found.length);
    // The first signal on the stream is the one with the detail.
    assert.deepEqual(JSON.parse(JSON.stringify(found[0])), {
      ...(expect.type && { type: expect.type }),
      ...((expect.resetsLocal || expect.resetsAt) && {
        resetsAt: expect.resetsLocal
          ? local(expect.resetsLocal)
          : expect.resetsAt,
      }),
    });
  });
}

test("codex date form with an ordinal parses, and garbage lines are ignored", () => {
  const line = JSON.stringify({
    type: "error",
    message: "You’ve hit your usage limit. Try again at Dec 5th, 2030 3:04 PM.",
  });
  assert.equal(codex.limitSignal(line)?.resetsAt, local([2030, 12, 5, 15, 4]));
  assert.equal(codex.limitSignal("not json"), undefined);
});

test("Codex limits put the provider to sleep even for a model-specific bucket", () => {
  assert.equal(codex.limitModel("seven_day_opus", "opus"), undefined);
});

test("skill load line and model matching", () => {
  const index = new Map([["canary", "/fixture/canary"]]);
  assert.equal(
    codex.skillLoadLine(["canary"], index),
    "Load these skills: [$canary](/fixture/canary/SKILL.md)",
  );
  assert.equal(codex.skillLoadLine([], index), "");
  assert.equal(codex.modelMatches("GPT-X", "gpt-x"), true);
});

test("Codex's agent gets its login through the setup stdin, clears the Claude token, and names its stop signal", async () => {
  let seen: any;
  const sandcastle = {
    codex: (model: string, options: object) => {
      seen = { model, ...options };
      return { buildPrintCommand: () => ({ command: "native-cli" }) };
    },
  };
  const built = await codex.buildAgent({
    sandcastle: sandcastle as never,
    model: "m",
    effort: "low",
  });
  assert.equal(seen.model, "m");
  assert.equal(seen.effort, "low");
  assert.equal(built.setupStdin, "fake-auth");
  assert.match(built.setupCommand, /\.codex\/auth\.json/);
  const run = built.agent.buildPrintCommand({} as never).command;
  assert.match(run, /unset [^;]*CLAUDE_CODE_OAUTH_TOKEN/);
  assert.ok(!run.includes("CLAUDE_CODE_TMPDIR"));
  assert.equal(codex.stopSignal, "SIGINT");
});
