import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue } from "../runner-fixture.ts";
import { fakeClock } from "../fakes.ts";
import { StageFailure } from "../../src/orchestration/runner/index.ts";
import { summarize } from "../../src/domain/outcome/index.ts";
import { captureConsole } from "../capture-console.ts";

// Captures the run log; `online` is flipped by the test, `probes` counts the checks.
const setup = (overrides = {}) => {
  const clock = fakeClock();
  const net = { online: true, probes: 0, probeAt: [] as number[] };
  const f = fixture(
    { landing: "request", ...overrides },
    {
      clock,
      probe: async () => {
        net.probes++;
        net.probeAt.push(clock.now());
        return net.online;
      },
    },
  );
  f.tracker.issues = async () => [issue(1)];
  const { lines: log, restore } = captureConsole();
  return { ...f, log, net, restore };
};

test("a failed fetch goes offline: no stage starts, the probe repeats every 5 min, and everything lands once back", async () => {
  const { runner, events, state, log, net, restore, forge, clock } = setup();
  const base = forge.base;
  let fetches = 0;
  forge.base = async (branch) => {
    if (fetches++ === 0) {
      net.online = false;
      throw new Error("fetch failed: Could not resolve host");
    }
    return base(branch);
  };
  const wait = clock.wait;
  let waits = 0;
  clock.wait = async (ms, signal) => {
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
  const { runner, state, net, restore, fakeStage, clock } = setup();
  let runs = 0;
  const impl = fakeStage.impl;
  fakeStage.impl = async (job, provider, role, prompt) => {
    if (role === "implementation" && runs++ === 0) {
      net.online = false;
      const wait = clock.wait;
      clock.wait = async (ms, signal) => {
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
  const { runner, restore, forge } = setup();
  forge.base = async () => {
    throw new Error("gh: HTTP 500");
  };
  const outcome = await runner.run("main").finally(restore);
  assert.equal(outcome.offlineMs, 0);
  assert.equal(outcome.stop.kind, "host-error");
});

test("an offline failure escaping a stage pauses the run instead of parking the issue", async () => {
  const { runner, state, net, restore, tracker, clock } = setup();
  const comments = tracker.comments;
  let calls = 0;
  tracker.comments = async (...args) => {
    if (calls++ === 0) {
      net.online = false;
      const wait = clock.wait;
      clock.wait = async (ms, signal) => {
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
