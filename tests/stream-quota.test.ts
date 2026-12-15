import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { defaults } from "../src/config/index.ts";
import { MachineStore } from "../src/machine.ts";
import { Quotas, validateUsage, type Reading } from "../src/quota.ts";
import { ScopeError, type StreamLimit } from "../src/providers/shared.ts";
import {
  claudeStreamLimit,
  claudeStreamReading,
  claudeUsage,
} from "../src/providers/claude/usage.ts";
import { StreamQuota } from "../src/stream-quota.ts";

// Scale: Claude Code 2.1.336 documents the event itself (in its bundled schema text): `utilization` is "the fraction of
// the window used (usually 0-1 ... values above 1 occur when usage runs past a window cap)" and `resetsAt` is unix epoch
// seconds, so claudeStreamLimit multiplies by 100 and caps at 100. The fixtures follow that shape. A live capture was
// not possible here (the sandbox has no Claude login: `claude -p` answers "Not logged in"), so they are not recordings.
const fixture = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`fixtures/stream/${name}`, import.meta.url)),
    "utf8",
  ).split("\n");
const limitsOf = (lines: string[]) => {
  const latest = new Map<string, StreamLimit>();
  for (const line of lines) {
    const limit = claudeStreamLimit(line);
    if (limit) latest.set(limit.type, limit);
  }
  return [...latest.values()];
};
const config = { ...defaults, providers: ["claude" as const] };
const store = () =>
  new MachineStore({
    dir: mkdtempSync(join(tmpdir(), "s-")),
    pids: { startTime: async () => "t" },
  });
const refused = async (): Promise<Reading> => {
  throw new ScopeError("no scope");
};

test("fixture stream yields utilization, reset time and limit type; bad lines are ignored", () => {
  assert.deepEqual(limitsOf(fixture("claude-rate-limit-events.jsonl")), [
    { type: "five_hour", utilization: 50, resetsAt: 1893456000 },
    { type: "seven_day", utilization: 80, resetsAt: 1893801600 },
  ]);
  assert.deepEqual(limitsOf(fixture("claude-no-rate-limit-event.jsonl")), []);
});

test("a stream reading equals the endpoint reading for the same usage", () => {
  const at = Date.now();
  const fromStream = claudeStreamReading(
    [{ type: "five_hour", utilization: 95, resetsAt: 1893456000 }],
    at,
  );
  const fromEndpoint = claudeUsage(
    {
      limits: [
        {
          kind: "session",
          percent: 95,
          resets_at: new Date(1893456000_000).toISOString(),
        },
        { kind: "weekly_all", percent: 10 },
      ],
    },
    at,
  );
  assert.deepEqual(fromStream.fiveHour, fromEndpoint.fiveHour);
});

test("a stream reading drives the same quota state as an endpoint reading", async () => {
  const s = new StreamQuota(store());
  await s.record(
    "claude",
    [{ type: "five_hour", utilization: 95, resetsAt: Date.now() / 1000 + 600 }],
    async () => "v",
  );
  const quotas = new Quotas(config, refused);
  quotas.stream = s;
  await quotas.refresh();
  const viaStream = quotas.stops("claude");
  assert.equal(viaStream.length, 1);
  const endpoint = new Quotas(config, async () =>
    validateUsage({
      observedAt: Date.now(),
      allowed: null,
      fiveHour: { remainingPercent: 5, resetsAt: Date.now() / 1000 + 600 },
      weekly: null,
      weeklyByModel: {},
    }),
  );
  await endpoint.refresh();
  assert.deepEqual(viaStream, endpoint.stops("claude"));
});

test("with no reading yet a Claude stage still starts, and doctor data stays unknown", async () => {
  const s = new StreamQuota(store());
  const quotas = new Quotas(config, refused);
  quotas.stream = s;
  await quotas.refresh();
  assert.equal(quotas.available("claude"), true);
  assert.deepEqual(quotas.stops("claude"), []);
  assert.equal(await s.reading("claude"), undefined);
});

test("a stage with no event records the Claude Code version and keeps quota unknown", async () => {
  const s = new StreamQuota(store());
  await s.record("claude", [], async () => "2.1.336 (Claude Code)");
  assert.equal((await s.saved("claude"))?.blind, "2.1.336 (Claude Code)");
  assert.equal(await s.reading("claude"), undefined);
  const quotas = new Quotas(config, refused);
  quotas.stream = s;
  await quotas.refresh();
  assert.equal(quotas.available("claude"), true);
  // A later stage with an event clears the warning.
  await s.record(
    "claude",
    [{ type: "five_hour", utilization: 10, resetsAt: null }],
    async () => "v",
  );
  assert.equal((await s.saved("claude"))?.blind, undefined);
  assert.equal((await s.reading("claude"))?.fiveHour?.remainingPercent, 90);
});

test("a stage with no event drops the earlier limits, so quota is unknown again", async () => {
  const s = new StreamQuota(store());
  await s.record(
    "claude",
    [{ type: "five_hour", utilization: 10, resetsAt: null }],
    async () => "v",
  );
  await s.record("claude", [], async () => "2.1.336 (Claude Code)");
  assert.equal(await s.reading("claude"), undefined);
});

test("doctor's warning names the Claude Code version, and only after a blind stage", async () => {
  const s = new StreamQuota(store());
  assert.equal(await s.warning("claude"), undefined);
  await s.record("claude", [], async () => "2.1.336 (Claude Code)");
  assert.match(
    (await s.warning("claude")) ?? "",
    /^WARN claude quota:.*Claude Code 2\.1\.336 \(Claude Code\)/,
  );
});

test("a 403 permission_error becomes ScopeError, and sharedUsage caches and rethrows it", async () => {
  const { claudeAdapter } = await import("../src/providers/claude/index.ts");
  const { sharedUsage } = await import("../src/quota.ts");
  const adapter = claudeAdapter(async () => "tok");
  const saved = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(
      JSON.stringify({
        type: "error",
        error: { type: "permission_error", message: "scope" },
      }),
      { status: 403 },
    );
  };
  const cfg = { ...config, quotaTimeoutMs: 5_000, quotaReadGapMs: 60_000 };
  try {
    await assert.rejects(adapter.readUsage(cfg), ScopeError);
    const shared = sharedUsage(store(), async (_p, c) => adapter.readUsage(c));
    await assert.rejects(shared("claude", cfg), ScopeError);
    await assert.rejects(shared("claude", cfg), ScopeError);
    assert.equal(calls, 2); // one direct, one shared; the second shared read came from the cache
  } finally {
    globalThis.fetch = saved;
  }
});
