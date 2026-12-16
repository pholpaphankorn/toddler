import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, stub } from "../runner-fixture.ts";
import { StageFailure } from "../../src/runner/index.ts";
import { summarize } from "../../src/outcome.ts";

// Captures the run log; `online` is flipped by the test, `probes` counts the checks.
const setup = (overrides = {}) => {
  const f = fixture({ landing: "request", ...overrides });
  const log: string[] = [];
  const state = { online: true, probes: 0, probeAt: [] as number[] };
  f.runner.probe = async () => {
    state.probes++;
    state.probeAt.push(f.runner.clock.now());
    return state.online;
  };
  f.runner.tracker.issues = async () => [issue(1)];
  const original = console.log;
  console.log = (...args) => void log.push(args.join(" "));
  return { ...f, log, net: state, restore: () => (console.log = original) };
};

test("a failed fetch goes offline: no stage starts, the probe repeats every 5 min, and everything lands once back", async () => {
  const { runner, events, state, log, net, restore } = setup();
  const base = runner.forge.base;
  let fetches = 0;
  runner.forge.base = async (branch) => {
    if (fetches++ === 0) {
      net.online = false;
      throw new Error("fetch failed: Could not resolve host");
    }
    return base(branch);
  };
  const wait = runner.scheduler.clock.wait;
  let waits = 0;
  runner.scheduler.clock.wait = async (ms, signal) => {
    await wait(ms, signal);
    if (ms === 5 * 60_000 && ++waits === 14) net.online = true;
  };
  const outcome = await runner.run("main").finally(restore);
  assert.equal(state.jobs[1].status, "landed");
  assert.deepEqual(outcome.landed, [1]);
  assert.equal(net.probes, 15); // one after the failure, then every 5 min
  assert.ok(
    net.probeAt
      .slice(1)
      .every((at, i) => at - net.probeAt[i] >= 5 * 60_000 - 1),
  );
  assert.equal(events.filter((e) => e[0] === "stage").length, 2);
  assert.equal(Math.round(outcome.offlineMs / 60_000), 70);
  assert.ok(log.some((l) => l.includes("offline: fetch failed")));
  assert.ok(log.some((l) => l.includes("still offline after 1 h")));
  assert.ok(log.some((l) => l.includes("back online after 70 min")));
  assert.ok(summarize(outcome).lines.includes("Offline: 70 min in total"));
});

test("a stage failing while offline leaves failedStages unchanged and re-runs", async () => {
  const { runner, state, net, restore } = setup();
  let runs = 0;
  const impl = stub(runner).impl;
  stub(runner).impl = async (job, provider, role, prompt) => {
    if (role === "implementation" && runs++ === 0) {
      net.online = false;
      const wait = runner.scheduler.clock.wait;
      runner.scheduler.clock.wait = async (ms, signal) => {
        await wait(ms, signal);
        net.online = true;
      };
      throw new StageFailure("agent lost its connection", "", undefined, true);
    }
    return impl(job, provider, role, prompt);
  };
  await runner.run("main").finally(restore);
  assert.equal(runs, 2);
  assert.equal(state.jobs[1].failedStages, 0);
  assert.equal(state.jobs[1].status, "landed");
});

test("a forge call failing while the probe answers is not offline", async () => {
  const { runner, restore } = setup();
  runner.forge.base = async () => {
    throw new Error("gh: HTTP 500");
  };
  const outcome = await runner.run("main").finally(restore);
  assert.equal(outcome.offlineMs, 0);
  assert.equal(outcome.stop.kind, "host-error");
});

test("an offline failure escaping a stage pauses the run instead of parking the issue", async () => {
  const { runner, state, net, restore } = setup();
  const comments = runner.tracker.comments;
  let calls = 0;
  runner.tracker.comments = async (...args) => {
    if (calls++ === 0) {
      net.online = false;
      const wait = runner.scheduler.clock.wait;
      runner.scheduler.clock.wait = async (ms, signal) => {
        await wait(ms, signal);
        net.online = true;
      };
      throw new Error("gh: could not resolve host");
    }
    return comments(...args);
  };
  await runner.run("main").finally(restore);
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(state.jobs[1].status, "landed");
});
