import test from "node:test";
import assert from "node:assert/strict";
import { config, fixture, issue } from "../../runner-fixture.ts";
import { fakeClock } from "../../fakes.ts";
import { defaults, type Config } from "../../../src/domain/config/index.ts";
import { Quotas } from "../../../src/domain/quota/index.ts";
import type { Reading } from "../../../src/domain/quota/reading.ts";
import { rateLimited } from "../../../src/adapters/providers/shared.ts";
import { summarize } from "../../../src/domain/outcome/index.ts";
import { captureConsole } from "../../capture-console.ts";

const capture = () => {
  const { lines: log, restore } = captureConsole();
  return { log, restore };
};
const good = (): Reading => ({
  observedAt: Date.now(),
  allowed: null,
  fiveHour: { remainingPercent: 50, resetsAt: null },
  weekly: { remainingPercent: 50, resetsAt: null },
  weeklyByModel: {},
});

test("hasRequest is asked once per issue across fill passes", async () => {
  const { runner, tracker, forge } = fixture();
  tracker.issues = async () => [issue(1), issue(2)];
  const asked: string[] = [];
  forge.hasRequest = async (branch: string) => {
    asked.push(branch);
    return branch.endsWith("-2");
  };
  for (let pass = 0; pass < 3; pass++)
    assert.deepEqual(
      (await runner.planning.candidates()).map((i) => i.number),
      [1],
    );
  assert.deepEqual(asked.sort(), ["toddler/issue-1", "toddler/issue-2"]);
});

test("a 429 waits for Retry-After (else 300 s), says rate limited and logs headers once", async () => {
  const run = async (headers: Record<string, string>) => {
    let now = 1_000_000_000_000;
    let reads = 0;
    const quotas = new Quotas(
      { ...defaults, providers: ["claude"] },
      async () => {
        if (reads++ === 0)
          throw rateLimited(new Response("", { status: 429, headers }), now);
        return good();
      },
    );
    quotas.now = () => now;
    const { log, restore } = capture();
    try {
      await quotas.refresh();
      assert.equal(quotas.available("claude"), false);
      const [stop] = quotas.sleeps("claude");
      assert.match(stop.reason, /rate limited/);
      // Polls inside the wait make no request.
      now += 60_000;
      await quotas.refresh();
      return {
        quotas,
        reads,
        log,
        now: () => now,
        advance: (ms: number) => (now += ms),
        readsNow: () => reads,
      };
    } finally {
      restore();
    }
  };
  const withHeader = await run({
    "retry-after": "90",
    "anthropic-ratelimit-requests-remaining": "0",
  });
  assert.equal(withHeader.readsNow(), 1);
  assert.equal(
    withHeader.log.filter((l) =>
      l.includes("anthropic-ratelimit-requests-remaining: 0"),
    ).length,
    1,
  );
  withHeader.advance(31_000); // 91 s since the 429
  await withHeader.quotas.refresh();
  assert.equal(withHeader.readsNow(), 2);
  assert.equal(withHeader.quotas.available("claude"), true);

  const without = await run({});
  without.advance(170_000); // 230 s since the 429: still held
  await without.quotas.refresh();
  assert.equal(without.readsNow(), 1);
  without.advance(71_000); // 301 s
  await without.quotas.refresh();
  assert.equal(without.readsNow(), 2);
});

test("failing quota reads log `unverified since` hourly and the summary names the provider", async () => {
  const clock = fakeClock();
  const overrides: Partial<Config> = { providers: ["claude"] };
  const quotas = new Quotas({ ...config, ...overrides }, async () => {
    throw new Error("down");
  });
  quotas.now = () => clock.now();
  const { runner, tracker, interrupt } = fixture(overrides, {
    clock,
    quotas,
  });
  tracker.issues = async () => [issue(1)];
  const started = clock.now();
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    await wait(ms, signal);
    if (clock.now() - started > 3.5 * 3_600_000) interrupt();
  };
  const { log, restore } = capture();
  const outcome = await runner.run("main").finally(restore);
  const lines = log.filter((l) => l.includes("claude unverified since"));
  assert.ok(lines.length >= 3 && lines.length <= 5, String(lines.length));
  assert.deepEqual(outcome.quotaUnverified, ["claude"]);
  assert.ok(summarize(outcome).lines.includes("Quota unverified: claude"));
});
