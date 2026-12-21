import { config, usage } from "../../runner-fixture.ts";

import test from "node:test";
import assert from "node:assert/strict";

import { Quotas } from "../../../src/domain/quota/index.ts";
import { validateUsage } from "../../../src/domain/quota/engine.ts";

import "../../../src/adapters/providers/index.ts";

test("quota validation rejects stale and invalid data and resets past windows", () => {
  // usage() stamps Date.now(); the module-level now goes stale once the suite runs past 60s
  const now = Date.now();
  assert.throws(() =>
    validateUsage({ ...usage(50), observedAt: now - 61000 }, now),
  );
  assert.throws(() =>
    validateUsage(
      { ...usage(50), fiveHour: { remainingPercent: NaN, resetsAt: null } },
      now,
    ),
  );
  assert.throws(() =>
    validateUsage(
      { ...usage(50), weekly: { remainingPercent: 101, resetsAt: null } },
      now,
    ),
  );
  assert.throws(() =>
    validateUsage(
      { ...usage(50), weekly: { remainingPercent: 50, resetsAt: NaN } },
      now,
    ),
  );
  assert.equal(
    validateUsage(
      {
        ...usage(50),
        fiveHour: { remainingPercent: 0, resetsAt: now / 1000 - 1 },
      },
      now,
    ).fiveHour?.remainingPercent,
    100,
  );
  assert.throws(
    () =>
      validateUsage(
        { remainingPercent: 50, resetsAt: 1, observedAt: now } as never,
        now,
      ),
    /README/,
  );
});

test("unknown quota fails closed", async () => {
  const quotas = new Quotas(config, async (provider) => {
    if (provider === "claude") throw new Error("network");
    return usage(50);
  });
  await quotas.refresh();
  assert.equal(quotas.available("codex"), true);
  assert.equal(quotas.available("claude"), false);
});
