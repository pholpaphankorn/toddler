import { config, usage } from "../../runner-fixture.ts";

import test from "node:test";
import assert from "node:assert/strict";

import { Quotas } from "../../../src/domain/quota/index.ts";
import { loadSleepConditions } from "../../../src/domain/quota/engine.ts";
import { readUsage } from "../../../src/domain/quota/reading.ts";

import { Scheduler } from "../../../src/orchestration/scheduler/index.ts";

import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import "../../../src/adapters/providers/index.ts";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelList } from "../../../src/domain/config/index.ts";

test("custom stop conditions stop a provider and preserve the first reason", async () => {
  const quotas = new Quotas(config, async () => usage(50), [
    () => [{ reason: "first" }],
    () => [{ reason: "second" }],
  ]);
  await quotas.refresh();
  assert.equal(
    quotas.sleeps("codex").find((s) => s.model === undefined)?.reason,
    "first",
  );
});

test("sleep modules run in order, put models to sleep, and re-read sleeping and unverifiable providers", async () => {
  const root = mkdtempSync(join(tmpdir(), "stops-"));
  try {
    writeFileSync(
      join(root, "first.mjs"),
      'export default ({ models }) => [{ model: models[0], reason: "first" }]',
    );
    writeFileSync(
      join(root, "second.mjs"),
      'export default ({ models }) => [{ model: models[0], reason: "second" }, { reason: "whole" }]',
    );
    const configured = {
      ...config,
      sleepConditions: ["first.mjs", "second.mjs"],
    };
    const conditions = await loadSleepConditions(root, configured);
    let calls = 0;
    const quotas = new Quotas(
      configured,
      async (provider) => {
        calls++;
        if (provider === "claude") throw new Error("unavailable");
        return usage(50);
      },
      conditions,
    );
    await quotas.refresh();
    assert.equal(
      quotas
        .sleeps("codex")
        .find(
          (s) =>
            s.model === modelList(config.roles.implementation.models.codex)[0],
        )?.reason,
      "first",
    );
    assert.equal(
      quotas.sleeps("codex").find((s) => s.model === undefined)?.reason,
      "whole",
    );
    assert.match(
      quotas.sleeps("claude").find((s) => s.model === undefined)?.reason!,
      /could not be verified/,
    );
    await quotas.refresh();
    assert.equal(calls, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("invalid stop modules and results fail with the module name", async () => {
  const root = mkdtempSync(join(tmpdir(), "stops-invalid-"));
  try {
    for (const [name, body] of Object.entries({
      export: "export default 1",
      throwing: 'export default () => { throw new Error("broken") }',
      promise: "export default async () => []",
      array: "export default () => ({})",
      reason: 'export default () => [{ reason: " " }]',
      model: 'export default () => [{ reason: "stop", model: "unknown" }]',
    })) {
      const file = `${name}.mjs`;
      writeFileSync(join(root, file), body);
      const configured = { ...config, sleepConditions: [file] };
      if (name === "export")
        await assert.rejects(
          loadSleepConditions(root, configured),
          new RegExp(file),
        );
      else {
        const conditions = await loadSleepConditions(root, configured);
        // A bad module is a failed read for the provider, not a thrown error.
        const quotas = new Quotas(
          configured,
          async () => usage(50),
          conditions,
        );
        await quotas.refresh();
        assert.equal(quotas.available("codex"), false);
        assert.match(
          quotas.sleeps("codex").find((s) => s.model === undefined)?.reason!,
          new RegExp(file),
        );
      }
    }
    await assert.rejects(
      loadSleepConditions(root, {
        ...config,
        sleepConditions: ["missing.mjs"],
      }),
      /missing.mjs/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("zero thresholds are disabled even at zero remaining", async () => {
  const configured = {
    ...config,
    sleepAt: {
      codex: { fiveHour: 0, weekly: 0 },
      claude: { fiveHour: 0, weekly: 0 },
    },
  };
  const quotas = new Quotas(configured, async () => usage(0));
  await quotas.refresh();
  assert.equal(quotas.available("codex"), true);
});

test("built-in stops run before custom conditions, which still run", async () => {
  let calls = 0;
  const quotas = new Quotas(config, async () => usage(5), [
    () => {
      calls++;
      return [{ reason: "custom" }];
    },
  ]);
  await quotas.refresh();
  assert.match(
    quotas.sleeps("codex").find((s) => s.model === undefined)?.reason!,
    /fiveHour remaining/,
  );
  assert.equal(calls, 2);
});

const now = Date.now();

test("old override JSON is rejected with README guidance", async () => {
  const previous = process.env.CODEX_USAGE_COMMAND;
  process.env.CODEX_USAGE_COMMAND = `printf '%s' '{"remainingPercent":50,"resetsAt":1,"observedAt":${Date.now()}}'`;
  try {
    await assert.rejects(readUsage("codex", config), /README/);
  } finally {
    if (previous === undefined) delete process.env.CODEX_USAGE_COMMAND;
    else process.env.CODEX_USAGE_COMMAND = previous;
  }
});

test("a scoped weekly stop applies only to the matching model and lifts on recovery", async () => {
  let remaining = 10;
  const scopedConfig = {
    ...config,
    roles: {
      ...config.roles,
      implementation: {
        ...config.roles.implementation,
        models: {
          ...config.roles.implementation.models,
          claude: "claude-sonnet",
        },
      },
      review: {
        ...config.roles.review,
        models: { ...config.roles.review.models, claude: "claude-fable-5" },
      },
    },
  };
  const quotas = new Quotas(scopedConfig, async () => ({
    ...usage(50),
    weeklyByModel: { Fable: { remainingPercent: remaining, resetsAt: null } },
  }));
  await quotas.refresh();
  assert.equal(quotas.available("claude", "claude-fable-5"), false);
  assert.equal(quotas.available("claude", "claude-sonnet"), true);
  remaining = 100;
  await quotas.refresh();
  assert.equal(quotas.available("claude", "claude-fable-5"), true);
});

test("a model sleep aborts only sessions on that model", async () => {
  let remaining = 50;
  const scopedConfig = {
    ...config,
    roles: {
      ...config.roles,
      implementation: {
        ...config.roles.implementation,
        models: {
          ...config.roles.implementation.models,
          claude: "claude-sonnet",
        },
      },
      review: {
        ...config.roles.review,
        models: { ...config.roles.review.models, claude: "claude-fable" },
      },
    },
  };
  const quotas = new Quotas(scopedConfig, async () => ({
    ...usage(50),
    weeklyByModel: { Fable: { remainingPercent: remaining, resetsAt: null } },
  }));
  const scheduler = new Scheduler({ config: scopedConfig, quotas });
  let reviewSignal!: AbortSignal;
  let implementationSignal!: AbortSignal;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const review = scheduler.run(
    scheduler.reserve("claude", "claude-fable"),
    async (signal) => {
      reviewSignal = signal;
      await pending;
    },
  );
  const implementation = scheduler.run(
    scheduler.reserve("claude", "claude-sonnet"),
    async (signal) => {
      implementationSignal = signal;
      await pending;
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  remaining = 10;
  await quotas.refresh();
  assert.equal(reviewSignal.aborted, true);
  assert.equal(implementationSignal.aborted, false);
  finish();
  await Promise.all([review, implementation]);
});

test("weekly stop affects only its provider", async () => {
  const quotas = new Quotas(config, async (provider) => ({
    ...usage(50),
    weekly: {
      remainingPercent: provider === "claude" ? 10 : 11,
      resetsAt: null,
    },
  }));
  await quotas.refresh();
  assert.equal(quotas.available("claude"), false);
  assert.equal(quotas.available("codex"), true);
});

test("at 5% both providers stop, and lift once a reading shows quota again", async () => {
  let remaining = 5;
  const quotas = new Quotas(config, async () => usage(remaining));
  await quotas.refresh();
  assert.equal(quotas.available("codex"), false);
  assert.equal(quotas.available("claude"), false);
  remaining = 100;
  await quotas.refresh();
  assert.equal(quotas.available("codex"), true);
});

test("a poll's quota drop aborts every active role of that provider, leaving the other usable", async () => {
  let codexRemaining = 50;
  const quotas = new Quotas(config, async (provider) =>
    usage(provider === "codex" ? codexRemaining : 50),
  );
  const scheduler = new Scheduler({ config, quotas });
  let entered = 0;
  const action = (signal: AbortSignal) =>
    new Promise((resolve, reject) => {
      entered++;
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
    });
  const runs = [
    scheduler.run(
      scheduler.reserve(
        "codex",
        modelList(config.roles.implementation.models.codex)[0],
      ),
      action,
    ),
    scheduler.run(
      scheduler.reserve(
        "codex",
        modelList(config.roles.review.models.codex)[0],
      ),
      action,
    ),
  ];
  while (entered < 2) await new Promise((resolve) => setImmediate(resolve));
  codexRemaining = 4;
  await scheduler.poll();
  const results = await Promise.allSettled(runs);
  assert.equal(
    results.every((result) => result.status === "rejected"),
    true,
  );
  assert.equal(quotas.available("claude"), true);
});
