import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { defaults } from "../src/config.ts";
import { MachineStore } from "../src/machine.ts";
import { Quotas, validateUsage, type Reading } from "../src/quota.ts";
import { ScopeError, type StreamLimit } from "../src/providers/shared.ts";
import {
  claudeStreamLimit,
  claudeStreamReading,
  claudeUsage,
} from "../src/providers/claude.ts";
import { StreamQuota } from "../src/stream-quota.ts";

// TODO(person): these fixtures are hand-written to the documented shape, NOT captured live (the sandbox has no login).
// Replace them with real `rate_limit_event` lines from `claude -p --output-format stream-json --verbose` and confirm
// that `utilization` is a 0-1 fraction (claudeStreamLimit multiplies by 100).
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
