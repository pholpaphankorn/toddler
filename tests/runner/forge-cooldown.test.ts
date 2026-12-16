import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, stub } from "../runner-fixture.ts";
import { defaults } from "../../src/config/index.ts";
import { Quotas } from "../../src/quota/index.ts";
import type { Reading } from "../../src/quota/reading.ts";
import { rateLimited } from "../../src/providers/shared.ts";

const quiet = () => {
  const original = console.log;
  console.log = () => {};
  return () => (console.log = original);
};
const good = (): Reading => ({
  observedAt: Date.now(),
  allowed: null,
  fiveHour: { remainingPercent: 50, resetsAt: null },
  weekly: { remainingPercent: 50, resetsAt: null },
  weeklyByModel: {},
});

test("quota polling keeps its 120 s interval while a forge rate limit sleeps", async () => {
  const { runner } = fixture({ landing: "request" });
  const restore = quiet();
  // A virtual clock: timers fire in order, one per turn, so concurrent waits don't add up.
  let now = 1_000_000_000_000;
  const timers: { at: number; resolve: () => void }[] = [];
  let done = false;
  const pump = () =>
    setImmediate(() => {
      timers.sort((a, b) => a.at - b.at);
      const next = timers.shift();
      if (next) {
        now = Math.max(now, next.at);
        next.resolve();
      }
      if (!done) pump();
    });
  runner.scheduler.clock = {
    now: () => now,
    wait: (ms, signal) =>
      new Promise<void>((resolve) => {
        const timer = { at: now + ms, resolve };
        timers.push(timer);
        signal?.addEventListener("abort", () => {
          const i = timers.indexOf(timer);
          if (i >= 0) timers.splice(i, 1);
          resolve();
        });
      }),
  };
  runner.ghCommand = async () => {
    throw new Error("gh: down");
  };
  let listed = 0;
  runner.tracker.issues = async () =>
    listed++ === 0 ? [issue(1)] : [issue(1), issue(2)];
  let limited = false;
  runner.forge.hasRequest = async (branch) => {
    if (branch.endsWith("-2")) {
      // One rate limit, then an answer: the issue is asked again after the reset.
      if (!limited) throw ((limited = true), new Error("HTTP 429"));
      return true;
    }
    return false;
  };
  const stageStart = now;
  stub(runner).impl = async () => {
    await runner.clock.wait(1_500_000);
    return { sha: "reviewed", stdout: "done", verification: "" };
  };
  const polls: number[] = [];
  runner.scheduler.quotas.refresh = async () => {
    polls.push(now);
    return [];
  };
  pump();
  await runner
    .run("main")
    .catch(() => {})
    .finally(() => {
      done = true;
      restore();
    });
  const inside = polls.filter(
    (at) => at > stageStart && at < stageStart + 1_400_000,
  );
  assert.ok(inside.length >= 10, `polls: ${inside.length}`);
  for (let i = 1; i < inside.length; i++)
    assert.ok(
      inside[i] - inside[i - 1] <= 125_000,
      `gap ${inside[i] - inside[i - 1]}`,
    );
});

test("the next quota read is not held up by a forge backoff that ends later", async () => {
  const { runner } = fixture();
  const restore = quiet();
  runner.tracker.issues = async () => [issue(1), issue(2)];
  runner.config.providers = ["claude"];
  const reads: number[] = [];
  const started = runner.clock.now();
  const quotas = new Quotas(
    { ...defaults, providers: ["claude"] },
    async () => {
      reads.push(runner.clock.now() - started);
      if (reads.length === 1)
        throw rateLimited(
          new Response("", { status: 429, headers: { "retry-after": "90" } }),
          runner.clock.now(),
        );
      runner.interrupted = true;
      return good();
    },
  );
  quotas.now = () => runner.clock.now();
  runner.scheduler.quotas = quotas;
  // Issue 2's dependency check fails once: a 1 minute backoff, then 2 min.
  let failed = 0;
  runner.tracker.blocked = async (item) => {
    if (item.number === 2 && failed++ < 2) throw new Error("gh: HTTP 502");
    return false;
  };
  await runner.run("main").finally(restore);
  assert.ok(reads.length >= 2, `reads: ${reads}`);
  assert.ok(reads[1] - reads[0] < 150_000, `reads: ${reads}`);
});
