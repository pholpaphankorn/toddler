import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../runner-fixture.ts";
import { forgeTokenVariables, sandboxEnv } from "../../src/gitauth.ts";

const WINDOW = 15 * 60_000;

// A forge that serves `limit` calls per window and answers HTTP 429 beyond it; it counts what it served and every attempt.
function setup(initial: number) {
  let limit = initial;
  const { runner } = fixture({ landing: "request" });
  const quiet = console.log;
  console.log = () => {};
  const t = {
    served: [] as { at: number; who: string }[],
    attempts: [] as number[],
  };
  const windowOf = () => Math.floor(runner.clock.now() / WINDOW);
  const call = async (who: string) => {
    t.attempts.push(runner.clock.now());
    const served = t.served.filter(
      (s) => Math.floor(s.at / WINDOW) === windowOf(),
    );
    if (served.length >= limit) throw new Error("HTTP 429");
    t.served.push({ at: runner.clock.now(), who });
    return false;
  };
  runner.forge.hasRequest = (branch) => call(branch);
  runner.ghCommand = async () => {
    throw new Error("gh: down");
  };
  runner.scheduler.nextPollAt = () => undefined;
  runner.retrying = true;
  return {
    runner,
    t,
    lift: () => (limit = Infinity),
    restore: () => (console.log = quiet),
  };
}

test("two loops share one forge budget and never serve more than one loop's limit", async () => {
  const { runner, t, restore } = setup(3);
  try {
    const implement = runner.budgeted("implement-review").forge;
    const finder = runner.budgeted("testing-finder").forge;
    await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) =>
        (n % 2 ? implement : finder).hasRequest(`b${n}`),
      ),
    );
    assert.equal(t.served.length, 6);
    const perWindow = new Map<number, number>();
    for (const s of t.served) {
      const w = Math.floor(s.at / WINDOW);
      perWindow.set(w, (perWindow.get(w) ?? 0) + 1);
    }
    for (const count of perWindow.values()) assert.ok(count <= 3);
    assert.ok(t.served.some((s) => s.who === "b2"));
  } finally {
    restore();
  }
});

test("a cooldown one loop starts holds back the other loop's calls", async () => {
  const { runner, t, lift, restore } = setup(0);
  try {
    const implement = runner.budgeted("implement-review").forge;
    const finder = runner.budgeted("testing-finder").forge;
    // The cooldown ends only when the test says so.
    let reset!: () => void;
    const held = new Promise<void>((resolve) => (reset = resolve));
    let skew = 0;
    runner.clock.now = () => Date.now() + skew;
    runner.clock.wait = async (ms) => {
      await held;
      skew += ms;
    };
    const first = implement.hasRequest("a");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(t.attempts.length, 1);
    assert.ok(runner.limited, "the first loop's 429 started a cooldown");
    // The limit lifts after the first attempt; the other loop asks during the cooldown.
    lift();
    const second = finder.hasRequest("b");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(t.attempts.length, 1, "no call while the cooldown runs");
    reset();
    await Promise.all([first, second]);
    assert.equal(
      t.attempts.length,
      3,
      "each loop asked once more after the reset",
    );
  } finally {
    restore();
  }
});

test("no sandbox session, finder included, receives a forge token", () => {
  const env: Record<string, string | undefined> = sandboxEnv();
  for (const name of forgeTokenVariables) assert.equal(env[name], "");
});
