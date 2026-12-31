import {
  fixture,
  config,
  usage,
  issue,
  report,
  parked,
} from "../../runner-fixture.ts";

import test from "node:test";
import assert from "node:assert/strict";

import { Quotas } from "../../../src/domain/quota/index.ts";

import "../../../src/adapters/providers/index.ts";

import { type Provider, modelList } from "../../../src/domain/config/index.ts";

test("slot busy: the poll falls due, its stop cancels the stage, and the job is back to ready without a round", async () => {
  const configured = { ...config, providers: ["codex"] as Provider[] };
  let remaining = 50;
  const quotas = new Quotas(configured, async () => usage(remaining));
  const { runner, state, tracker, fakeStage, interrupt, clock } = fixture(
    configured,
    { quotas },
  );
  tracker.issues = async () => [issue(1)];
  const polls: number[] = [];
  let aborted = false;
  let entered = false;
  let now = 1_000_000;
  clock.now = () => now;
  clock.wait = async (ms) => {
    now += ms;
    if (runner.activity.working.length) {
      // The poll wait while the stage holds the slot: the next read finds a stop.
      while (!entered) await new Promise((resolve) => setImmediate(resolve));
      polls.push(ms);
      remaining = 4;
    } else interrupt();
  };
  fakeStage.impl = async (_job, provider, role) =>
    runner.agents.scheduler.run(
      runner.agents.scheduler.reserve(
        provider,
        modelList(configured.roles[role].models[provider])[0],
      ),
      (signal) =>
        new Promise<never>((_, reject) => {
          entered = true;
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(signal.reason);
          });
        }),
    );
  await runner.run("main");
  assert.deepEqual(polls, [config.pollIntervalMs]);
  assert.equal(aborted, true);
  assert.equal(state.jobs[1].status, "implementation");
  assert.equal(state.jobs[1].reviewRounds, 0);
  assert.equal(state.jobs[1].attention, undefined);
});

test("the poll repeats while one stage holds the slot, also after a wait that ends early", async () => {
  const { runner, tracker, fakeStage, clock, quotas } = fixture();
  tracker.issues = async () => [issue(1)];
  let now = 1_000_000;
  let finish: (() => void) | undefined;
  const waits: number[] = [];
  let early = true;
  clock.now = () => now;
  clock.wait = async (ms, signal) => {
    if (!runner.activity.working.length) return;
    // Let the stage start (and its re-reads finish) before the first wake.
    while (!finish) await new Promise((resolve) => setImmediate(resolve));
    waits.push(ms);
    // The first wake lands 2 ms short of due, like a timer firing early.
    now += early ? ms - 2 : ms;
    early = false;
    await new Promise((resolve) => setImmediate(resolve));
    if (waits.length >= 4) finish?.();
  };
  const polls: number[] = [];
  const refresh = quotas.refresh.bind(quotas);
  quotas.refresh = async () => {
    polls.push(now);
    return refresh();
  };
  fakeStage.impl = (_job, _provider, role) =>
    role === "review"
      ? Promise.resolve({ sha: "reviewed", stdout: report(), verification: "" })
      : new Promise((resolve) => {
          const release = () =>
            resolve({ sha: "reviewed", stdout: "done", verification: "" });
          // A poll that is never re-armed calls no finish: the stage then ends on its own and the asserts below fail.
          const timer = setTimeout(release, 5_000);
          finish = () => {
            clearTimeout(timer);
            release();
          };
        });
  await runner.run("main");
  // The wait is re-armed after every wake, early or not.
  assert.ok(waits.length >= 4);
  assert.ok(polls.length >= 4);
});

test("an interrupt during a stage drains the run without spinning on an aborted poll wait", async () => {
  const { runner, tracker, fakeStage, interrupt, clock } = fixture();
  tracker.issues = async () => [issue(1)];
  let waits = 0;
  clock.now = () => Date.now();
  // Like realClock: an aborted signal ends the wait at once.
  clock.wait = async (_ms, signal) => {
    waits++;
    if (!runner.activity.working.length) return;
    await parked(signal);
  };
  fakeStage.impl = async () => {
    interrupt();
    await new Promise((resolve) => setImmediate(resolve));
    return { sha: "reviewed", stdout: "done", verification: "" };
  };
  await runner.run("main");
  assert.ok(waits < 10, `waits: ${waits}`);
});
