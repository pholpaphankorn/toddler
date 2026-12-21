import { config, usage, issue } from "../../runner-fixture.ts";

import test from "node:test";
import assert from "node:assert/strict";

import { Quotas } from "../../../src/domain/quota/index.ts";

import { Scheduler } from "../../../src/orchestration/scheduler/index.ts";

import "../../../src/adapters/providers/index.ts";

import { type Provider } from "../../../src/domain/config/index.ts";

test("project ranker drives the implementer choice", async () => {
  const { loadRanker } = await import("../../../src/domain/rankers/index.ts");
  const configured = {
    ...config,
    ranking: "tests/fixtures/ranking/reverse.ts",
  };
  const ranker = await loadRanker(process.cwd(), configured);
  const quotas = new Quotas(configured, async () => usage(50));
  await quotas.refresh();
  assert.equal(
    new Scheduler({ config: configured, quotas, ranker }).pick(
      "implementation",
      issue(1),
    )!.provider,
    "claude",
  );
});

test("project ranker rejects missing modules and non-function exports", async () => {
  const { loadRanker } = await import("../../../src/domain/rankers/index.ts");
  for (const name of ["missing.js", "invalid.js"]) {
    const path = `tests/fixtures/ranking/${name}`;
    await assert.rejects(
      loadRanker(process.cwd(), { ...config, ranking: path }),
      (error: Error) => error.message.includes(path),
    );
  }
});

test("project ranker failures stop scheduling and identify the module", async () => {
  const { loadRanker } = await import("../../../src/domain/rankers/index.ts");
  for (const name of [
    "throw.js",
    "drop.js",
    "duplicate.js",
    "unknown.js",
    "promise.js",
  ]) {
    const path = `tests/fixtures/ranking/${name}`;
    const configured = { ...config, ranking: path };
    const ranker = await loadRanker(process.cwd(), configured);
    const quotas = new Quotas(configured, async () => usage(50));
    await quotas.refresh();
    assert.throws(
      () =>
        new Scheduler({ config: configured, quotas, ranker }).pick(
          "implementation",
          issue(1),
        ),
      (error: Error) => error.message.includes(path),
    );
  }
});

test("project ranker is not called with one available candidate", async () => {
  const { loadRanker } = await import("../../../src/domain/rankers/index.ts");
  const configured = {
    ...config,
    providers: ["codex"] as Provider[],
    ranking: "tests/fixtures/ranking/throw.js",
  };
  const ranker = await loadRanker(process.cwd(), configured);
  const quotas = new Quotas(configured, async () => usage(50));
  await quotas.refresh();
  assert.equal(
    new Scheduler({ config: configured, quotas, ranker }).pick(
      "implementation",
      issue(1),
    )!.provider,
    "codex",
  );
});
