import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MachineStore } from "../../../src/infrastructure/utils/index.ts";
import {
  SessionCap,
  capSessions,
} from "../../../src/orchestration/stage/index.ts";
import { renderSummary } from "../../../src/domain/outcome/index.ts";
import type { StageRunner } from "../../../src/orchestration/stage/index.ts";

const dir = () => mkdtempSync(join(tmpdir(), "cap-"));
const live = { startTime: async () => "t" };
const run = (d: string, cap: number, pid: number) =>
  new SessionCap({
    store: new MachineStore({ dir: d, pids: live, pid }),
    cap: () => cap,
    pollMs: 2,
  });

// A fake stage whose sessions last a few ms and count how many overlap, machine-wide.
function fake(counter: { now: number; max: number }): StageRunner {
  const session = async () => {
    counter.max = Math.max(counter.max, ++counter.now);
    await new Promise((r) => setTimeout(r, 5));
    counter.now--;
  };
  return {
    run: async () => (await session(), {}) as never,
    score: async () => (await session(), ""),
  };
}
const held = async (cap: SessionCap, s: StageRunner, r: never) => {
  const release = await cap.acquire("#1 implementer");
  try {
    return await s.run(r);
  } finally {
    release();
  }
};
const request = (n: number, finder = false) =>
  ({
    job: { number: n },
    role: "implementer",
    finder,
    signal: new AbortController().signal,
  }) as never;

test("two runs of ten sessions each never exceed a machine cap of ten", async () => {
  const d = dir();
  const counter = { now: 0, max: 0 };
  const a = run(d, 10, 1);
  const b = run(d, 10, 2);
  const sa = capSessions(fake(counter), a);
  const sb = capSessions(fake(counter), b);
  await Promise.all(
    Array.from({ length: 10 }, (_, i) => [
      held(a, sa, request(i)),
      sb.score!("sha", "codex", "m", "task" as never, undefined as never),
    ]).flat(),
  );
  assert.equal(counter.max, 10);
  assert.ok(b.waits.length + a.waits.length > 0);
  assert.ok([...a.waits, ...b.waits].every((w) => w.ms !== undefined));
});

test("a session ending lets the next waiting one start; a finder holds a slot", async () => {
  const d = dir();
  const cap = run(d, 1, 1);
  const releaseFinder = await cap.acquire("finder");
  let started = false;
  const next = cap.acquire("#1 implementer").then((r) => ((started = true), r));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(started, false);
  releaseFinder();
  (await next)();
  assert.equal(cap.waits.length, 1);

  const counter = { now: 0, max: 0 };
  const stage = capSessions(fake(counter), cap);
  await Promise.all([
    held(cap, stage, request(0, true)),
    held(cap, stage, request(1)),
  ]);
  assert.equal(counter.max, 1);
  assert.equal(cap.waits.at(-1)?.what, "#1 implementer");
});

test("a stop releases every slot the run held and ends a wait", async () => {
  const d = dir();
  const a = run(d, 2, 1);
  const b = run(d, 2, 2);
  await a.acquire("x");
  await a.acquire("y");
  const stopped = new AbortController();
  const pending = b.acquire("z", stopped.signal);
  await new Promise((r) => setTimeout(r, 20));
  stopped.abort();
  await assert.rejects(pending);
  await a.releaseAll();
  (await b.acquire("w"))();
  assert.equal(b.waits.at(-1)?.what, "z");
  const c = await run(d, 2, 3).acquire("after");
  c();
});

// Intent: toddler run works where `ps` cannot start, and the machine cap still holds there: a run that reads every
// running pid's start time as "" still counts a slot another live run recorded with its start time.
test("a run that cannot read start times still counts another live run's slot", async () => {
  const d = dir();
  const a = run(d, 1, 1);
  await a.acquire("#1 implementer");
  const b = new SessionCap({
    store: new MachineStore({
      dir: d,
      pids: { startTime: async () => "" },
      pid: 2,
    }),
    cap: () => 1,
    pollMs: 2,
  });
  const stopped = new AbortController();
  const pending = b.acquire("#2 implementer", stopped.signal);
  await new Promise((r) => setTimeout(r, 20));
  stopped.abort();
  await assert.rejects(pending);
  assert.deepEqual(b.waits, [{ what: "#2 implementer" }]);
});

test("the summary records each wait", () => {
  const text = renderSummary({
    stop: { kind: "idle" },
    sleptMs: 0,
    offlineMs: 0,
    rateLimitedMs: 0,
    quotaUnverified: [],
    landed: [],
    waiting: [],
    attention: [],
    slotWaits: [{ what: "#4 implementer", ms: 3000 }, { what: "finder" }],
  } as never);
  assert.match(text, /#4 implementer waited 3s for a free session slot/);
  assert.match(text, /finder is still waiting/);
});
