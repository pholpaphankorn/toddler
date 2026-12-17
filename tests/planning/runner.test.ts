import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture, issue } from "../runner-fixture.ts";

type Hooks = { planner: unknown; loops: readonly string[] };

test("planning runs once, before the first selection, with this run's loops", async () => {
  const { runner, events } = fixture();
  runner.tracker.issues = async () => [issue(1)];
  let loops: readonly string[] | undefined;
  (runner as unknown as Hooks).loops = ["implement-review"];
  (runner as unknown as Hooks).planner = async (input: {
    settings: { loops: readonly string[] };
  }) => {
    loops = input.settings.loops;
    events.push(["plan"]);
    return JSON.stringify({ order: [] });
  };
  await runner.run("main");
  assert.deepEqual(loops, ["implement-review"]);
  assert.equal(events.filter((e) => e[0] === "plan").length, 1);
  const plan = events.findIndex((e) => e[0] === "plan");
  const stage = events.findIndex((e) => e[0] === "stage");
  assert.ok(plan >= 0 && stage > plan);
});

test("a throwing or invalid planner leaves selection unchanged", async () => {
  for (const planner of [
    async () => {
      throw new Error("boom");
    },
    async () => "not json",
  ]) {
    const { runner, events } = fixture();
    runner.tracker.issues = async () => [issue(1)];
    (runner as unknown as Hooks).planner = planner;
    await runner.run("main");
    assert.equal(runner.plan, undefined);
    assert.ok(events.some((e) => e[0] === "stage"));
  }
});
