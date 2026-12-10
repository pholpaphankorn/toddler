import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { weeklyLeft } from "../src/quota.ts";
import type { LimitSignal } from "../src/providers/shared.ts";
const now = Date.now();
const fake = <T>(value: unknown) => value as T;
const dir = fileURLToPath(new URL("fixtures/limits/", import.meta.url));
const local = (a: number[]) =>
  new Date(a[0], a[1] - 1, a[2], a[3], a[4]).getTime();
import { claudeAdapter, claudeUsage } from "../src/providers/claude.ts";
const claude = claudeAdapter(async () => "fake-oauth");
test("Claude parses limits and ignores unrelated and surface rows", () => {
  const reset = new Date(now + 100000).toISOString();
  const reading = claudeUsage(
    {
      limits: [
        { kind: "session", percent: 20, resets_at: reset },
        { kind: "weekly_all", percent: 30, resets_at: null },
        {
          kind: "weekly_scoped",
          percent: 80,
          resets_at: reset,
          scope: { model: { display_name: "Fable 5" } },
        },
        {
          kind: "weekly_scoped",
          percent: 100,
          scope: { surface: {}, model: { display_name: "ignored" } },
        },
        { kind: "seven_day_oauth_apps", percent: 100 },
      ],
    },
    now,
  );
  assert.equal(reading.fiveHour?.remainingPercent, 80);
  assert.equal(reading.fiveHour?.resetsAt, (now + 100000) / 1000);
  assert.equal(reading.weekly?.remainingPercent, 70);
  assert.deepEqual(Object.keys(reading.weeklyByModel), ["Fable 5"]);
  assert.equal(weeklyLeft(reading, "claude-fable-5", "claude"), 20);
  assert.equal(weeklyLeft(reading, "claude-other", "claude"), 70);
  assert.equal(
    claudeUsage(
      {
        limits: [
          { kind: "weekly_all", percent: 25 },
          { kind: "session", percent: null },
        ],
      },
      now,
    ).fiveHour,
    null,
  );
  assert.throws(() => claudeUsage({}, now));
  assert.throws(() => claudeUsage({ limits: [] }, now));
});
test("Claude ignores invalid percentages in unrelated and unscoped rows", () => {
  const reading = claudeUsage(
    fake({
      limits: [
        { kind: "weekly_all", percent: 20 },
        { kind: "seven_day_oauth_apps", percent: "unknown" },
        { kind: "weekly_scoped", percent: "unknown", scope: {} },
      ],
    }),
    now,
  );
  assert.equal(reading.weekly?.remainingPercent, 80);
  assert.deepEqual(reading.weeklyByModel, {});
});

test("Claude reports no ordinary usage permission", () => {
  assert.equal(
    claudeUsage({ limits: [{ kind: "weekly_all", percent: 5 }] }, now).allowed,
    null,
  );
});

test("Claude ignores Codex usage-limit errors", () => {
  const line = JSON.stringify({
    type: "error",
    message: "You’ve hit your usage limit. Try again at Dec 5th, 2030 3:04 PM.",
  });
  assert.equal(claude.limitSignal(line), undefined);
});
for (const name of readdirSync(dir).filter((name) =>
  name.startsWith("claude"),
)) {
  test(`limit recogniser: ${name}`, () => {
    const fixture = JSON.parse(readFileSync(join(dir, name), "utf8"));
    assert.match(fixture.note, /source reading/);
    const now = fixture.now ? local(fixture.now) : Date.now();
    const found = fixture.lines
      .map((line: unknown) => claude.limitSignal(JSON.stringify(line), now))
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

test("which stop: per-model buckets stop the model, everything else the provider", () => {
  assert.equal(
    claude.limitModel("seven_day_opus", "claude-opus-4"),
    "claude-opus-4",
  );
  assert.equal(
    claude.limitModel("seven_day_opus", "claude-sonnet-4"),
    undefined,
  );
  for (const type of [
    "five_hour",
    "seven_day",
    "seven_day_overage_included",
    "overage",
    "new_thing",
    undefined,
  ])
    assert.equal(claude.limitModel(type, "claude-opus-4"), undefined);
});
test("skill load line and model matching", () => {
  const index = new Map([["canary", "/fixture/canary"]]);
  assert.equal(
    claude.skillLoadLine(["canary"], index),
    "\nBefore doing anything else, read and follow these skill files: /fixture/canary/SKILL.md\n",
  );
  assert.equal(claude.skillLoadLine([], index), "");
  assert.equal(claude.modelMatches("Fable 5", "claude-fable-5"), true);
});

test("Claude's agent gets its token and private temp directory, and it names its stop signal", async () => {
  let seen: any;
  const sandcastle = {
    claudeCode: (model: string, options: object) => {
      seen = { model, ...options };
      return { buildPrintCommand: () => ({ command: "native-cli" }) };
    },
  };
  const built = await claude.buildAgent({
    sandcastle: fake(sandcastle),
    model: "m",
    effort: "high",
  });
  assert.equal(seen.model, "m");
  assert.equal(seen.effort, "high");
  assert.equal(seen.env.CLAUDE_CODE_OAUTH_TOKEN, "fake-oauth");
  assert.equal(seen.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
  assert.equal(built.setupCommand, "");
  assert.equal(built.setupStdin, undefined);
  const run = built.agent.buildPrintCommand({} as never).command;
  assert.ok(run.includes('CLAUDE_CODE_TMPDIR="$TMPDIR"'));
  assert.ok(!/unset [^;]*CLAUDE_CODE_OAUTH_TOKEN/.test(run));
  assert.equal(claude.stopSignal, "SIGTERM");
});
test("the Keychain is not read when CLAUDE_CONFIG_DIR is set", async () => {
  const { claudeCredentials } = await import("../src/providers/claude.ts");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "claude-config-"));
  writeFileSync(
    join(dir, ".credentials.json"),
    JSON.stringify({ claudeAiOauth: { accessToken: "from-file" } }),
  );
  let reads = 0;
  const keychain = async () => {
    reads++;
    return JSON.stringify({ claudeAiOauth: { accessToken: "from-keychain" } });
  };
  const saved = process.env.CLAUDE_CONFIG_DIR;
  try {
    process.env.CLAUDE_CONFIG_DIR = dir;
    assert.equal((await claudeCredentials(keychain))?.accessToken, "from-file");
    assert.equal(reads, 0);
    delete process.env.CLAUDE_CONFIG_DIR;
    assert.equal(
      (await claudeCredentials(keychain))?.accessToken,
      "from-keychain",
    );
    assert.equal(reads, 1);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});
