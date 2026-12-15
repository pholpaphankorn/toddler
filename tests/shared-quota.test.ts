import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defaults } from "../src/config/index.ts";
import { MachineStore } from "../src/machine.ts";
import { Quotas, sharedUsage, type Reading } from "../src/quota.ts";
import { rateLimited } from "../src/providers/shared.ts";

const good = (): Reading => ({
  observedAt: Date.now(),
  fiveHour: { remainingPercent: 90, resetsAt: null },
  weekly: { remainingPercent: 90, resetsAt: null },
  weeklyByModel: {},
  allowed: true,
});
const config = { ...defaults, providers: ["claude" as const] };
const setup = (fetch: () => Promise<Reading>) => {
  const store = new MachineStore({
    dir: mkdtempSync(join(tmpdir(), "q-")),
    pids: { startTime: async () => "t" },
  });
  let now = Date.now();
  let reads = 0;
  const read = sharedUsage(
    store,
    async () => {
      reads++;
      return fetch();
    },
    () => now,
  );
  return {
    read,
    store,
    reads: () => reads,
    now: () => now,
    advance: (ms: number) => (now += ms),
    quotas: () => new Quotas(config, read),
  };
};

test("two runs reading in one interval cause one network read", async () => {
  const s = setup(async () => good());
  const a = s.quotas(),
    b = s.quotas();
  await Promise.all([a.refresh(), b.refresh()]);
  assert.equal(s.reads(), 1);
  assert.ok(a.available("claude") && b.available("claude"));
  s.advance(config.quotaReadGapMs + 1);
  await a.refresh();
  assert.equal(s.reads(), 2);
});

test("a 429 holds both runs until the back-off ends; running sessions are not cancelled", async () => {
  let fail = true;
  const s = setup(async () => {
    if (fail) throw rateLimited(new Response("", { status: 429 }));
    return good();
  });
  const a = s.quotas(),
    b = s.quotas();
  a.now = b.now = s.now;
  let cancelled = 0;
  a.onStop = b.onStop = () => cancelled++;
  await a.refresh();
  await b.refresh();
  assert.equal(s.reads(), 1);
  assert.ok(!a.available("claude") && !b.available("claude"));
  assert.equal(cancelled, 0);
  fail = false;
  s.advance(299_000);
  await b.refresh();
  assert.equal(s.reads(), 1);
  s.advance(2_000);
  await a.refresh();
  await b.refresh();
  assert.ok(a.available("claude") && b.available("claude"));
});

test("Retry-After sets the back-off, capped at one hour", async () => {
  for (const [headers, ms] of [
    [{ "retry-after": "90" }, 90_000],
    [{}, 300_000],
    [{ "retry-after": "99999" }, 3_600_000],
  ] as const) {
    const s = setup(async () => {
      throw rateLimited(new Response("", { status: 403, headers }));
    });
    await assert.rejects(() => s.read("claude", config), {
      retryAfterMs: ms,
    });
    s.advance(ms - 1);
    await assert.rejects(() => s.read("claude", config), {
      name: "Error",
    });
    assert.equal(s.reads(), 1);
    s.advance(2);
    await assert.rejects(() => s.read("claude", config));
    assert.equal(s.reads(), 2);
  }
});

test("a failing read is shared too: one network read per interval", async () => {
  const s = setup(async () => {
    throw new Error("HTTP 500");
  });
  await assert.rejects(s.read("claude", config), /HTTP 500/);
  await assert.rejects(s.read("claude", config), /HTTP 500/);
  assert.equal(s.reads(), 1);
  s.advance(config.quotaReadGapMs + 1);
  await assert.rejects(s.read("claude", config));
  assert.equal(s.reads(), 2);
});

test("a slow read does not hold the machine lock", async () => {
  let release!: () => void;
  const s = setup(
    () => new Promise<Reading>((r) => (release = () => r(good()))),
  );
  const slow = s.read("claude", config);
  await new Promise((r) => setTimeout(r, 30));
  await s.store.withLock(() => undefined);
  release();
  await slow;
  assert.equal(s.reads(), 1);
});
