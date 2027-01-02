import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../../runner-fixture.ts";
import { fakeClock, fakeForge } from "../../fakes.ts";
import { forgeTokenVariables } from "../../../src/adapters/forge/index.ts";
import { stageEnvironment } from "../../../src/entry/cli/sandbox-env.ts";
import type { Outage } from "../../../src/orchestration/runner/outage/index.ts";
import { captureConsole } from "../../capture-console.ts";

const WINDOW = 15 * 60_000;
const tick = () => new Promise((resolve) => setImmediate(resolve));

// A counting fake forge serving `limit` calls per window and answering HTTP 429 beyond it.
// `served` is what it answered, `attempts` every call that reached it. The cooldown ends only when `reset()` runs.
// `overrides` are methods of that forge a test scripts itself.
function setup(initial: number, overrides: Record<string, unknown> = {}) {
  let limit = initial;
  const clock = fakeClock();
  const { runner, forge } = fixture(
    { landing: "request" },
    {
      clock,
      forge: fakeForge([], { none: false }, overrides),
      gh: async () => {
        throw new Error("gh: down");
      },
      scheduler: { nextPollAt: () => undefined },
      retrying: true,
    },
  );
  const { restore } = captureConsole();
  const t = { served: [] as number[], attempts: [] as string[] };
  let skew = 0;
  clock.now = () => Date.now() + skew;
  let reset!: () => void;
  const held = new Promise<void>((resolve) => (reset = resolve));
  clock.wait = async (ms) => {
    await held;
    skew += ms;
  };
  forge.hasRequest = async (branch) => {
    t.attempts.push(branch);
    const now = clock.now();
    const window = Math.floor(now / WINDOW);
    if (
      t.served.filter((s) => Math.floor(s / WINDOW) === window).length >= limit
    )
      throw new Error("HTTP 429");
    t.served.push(now);
    return false;
  };
  return {
    runner,
    t,
    reset: () => reset(),
    lift: () => (limit = Infinity),
    restore,
  };
}

// Whether a rate-limit sleep is running now: whoever waits for the forge to open is still waiting a turn later.
const coolingDown = async (outage: Outage) => {
  let open = false;
  void outage.waitOpen().then(() => (open = true));
  await tick();
  return !open;
};

// Both loops call the run's one budgeted forge.
const loops = (runner: ReturnType<typeof setup>["runner"]) => ({
  implement: runner.outage.forge,
  finder: runner.outage.forge,
});

test("a finder loop stops calling once the implement loop's 429 starts the cooldown", async () => {
  const { runner, t, reset, restore } = setup(3);
  try {
    const { implement, finder } = loops(runner);
    for (const n of [1, 2, 3]) await implement.hasRequest(`a${n}`);
    const rejected = implement.hasRequest("a4");
    await tick();
    assert.equal(
      t.attempts.length,
      4,
      "the fourth call reached the forge: 429",
    );
    const others = [finder.hasRequest("f1"), finder.hasRequest("f2")];
    await tick();
    assert.deepEqual(
      t.attempts,
      ["a1", "a2", "a3", "a4"],
      "the finder's calls never reached the forge during the cooldown",
    );
    reset();
    await Promise.all([rejected, ...others]);
    assert.equal(t.served.length, 6);
    const perWindow = new Map<number, number>();
    for (const at of t.served) {
      const w = Math.floor(at / WINDOW);
      perWindow.set(w, (perWindow.get(w) ?? 0) + 1);
    }
    for (const count of perWindow.values()) assert.ok(count <= 3);
  } finally {
    restore();
  }
});

test("a cooldown the finder starts holds back the implement loop's calls", async () => {
  const { runner, t, lift, reset, restore } = setup(0);
  try {
    const { implement, finder } = loops(runner);
    const first = finder.hasRequest("f");
    await tick();
    assert.equal(t.attempts.length, 1);
    assert.ok(
      await coolingDown(runner.outage),
      "the finder's 429 started a cooldown",
    );
    lift();
    const second = implement.hasRequest("a");
    await tick();
    assert.equal(t.attempts.length, 1, "no call while the cooldown runs");
    reset();
    await Promise.all([first, second]);
    assert.deepEqual(t.attempts, ["f", "f", "a"]);
  } finally {
    restore();
  }
});

test("the budget wraps only the async forge calls and leaves the synchronous ones alone", () => {
  const { runner, restore } = setup(1, {
    closeIssue: () => () => Promise.resolve(1),
    doctorChecks: () => [],
    tracker: {},
  });
  try {
    const tracker = runner.outage.tracker;
    assert.equal(typeof tracker.branch(7), "string");
    assert.ok(!String(tracker.branch(7)).includes("[object Promise]"));
    assert.equal(typeof runner.outage.forge.closeIssue!(1), "function");
    assert.ok(runner.outage.forge.tracker);
  } finally {
    restore();
  }
});

test("lineage and the close function closeIssue returns wait out a cooldown", async () => {
  const seen: string[] = [];
  const { runner, t, lift, reset, restore } = setup(0, {
    closeIssue: () => async () => void seen.push("close"),
    tracker: { lineage: async () => void seen.push("lineage") },
  });
  try {
    const forge = runner.outage.forge as unknown as {
      closeIssue(n: number): () => Promise<void>;
      tracker: { lineage(n: number): Promise<void> };
    };
    const first = runner.outage.forge.hasRequest("x");
    await tick();
    assert.ok(await coolingDown(runner.outage));
    lift();
    const pending = [forge.tracker.lineage(1), forge.closeIssue(1)()];
    await tick();
    assert.deepEqual(seen, [], "held back during the cooldown");
    reset();
    await Promise.all([first, ...pending]);
    assert.deepEqual(seen.sort(), ["close", "lineage"]);
    assert.equal(t.attempts.length, 2);
  } finally {
    restore();
  }
});

test("a write that fails ambiguously is not asked again", async () => {
  let calls = 0;
  const { runner, restore } = setup(1, {
    deliver: async () => {
      calls++;
      throw new Error("socket hang up");
    },
  });
  try {
    await assert.rejects(
      runner.outage.forge.deliver({} as never),
      /socket hang up/,
    );
    assert.equal(calls, 1);
  } finally {
    restore();
  }
});

test("no stage environment, a finder's included, carries a forge token", () => {
  const saved = Object.fromEntries(
    forgeTokenVariables().map((name) => [name, process.env[name]]),
  );
  for (const name of forgeTokenVariables()) process.env[name] = "secret";
  try {
    const env: Record<string, string | undefined> = stageEnvironment(undefined);
    for (const name of forgeTokenVariables()) assert.equal(env[name], "");
  } finally {
    for (const [name, value] of Object.entries(saved))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  }
});
