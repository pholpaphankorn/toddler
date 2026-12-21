import { landing } from "./fixture.ts";

import { fixture, issue, parked } from "../../runner-fixture.ts";

import test from "node:test";
import assert from "node:assert/strict";

import { writeFileSync, rmSync } from "node:fs";
import "../../../src/adapters/providers/index.ts";

import { join } from "node:path";

import { landingRepo, pass, quiet } from "../../landing-repo.ts";

test("regression: a failed local fast-forward never ends in landed and keeps dependents blocked", async () => {
  const repo = landingRepo();
  try {
    const before = repo.git("rev-parse", "main");
    const { runner, state, tracker, clock, interrupt } = landing(repo, pass);
    tracker.issues = async () => [issue(1), issue(2)];
    tracker.blocked = async (item, landed) => item.number === 2 && !landed!(1);
    // Any git error while moving the base: here another git process holds the index.
    writeFileSync(join(repo.root, ".git", "index.lock"), "");
    clock.wait = async (_ms, signal) => {
      if (runner.landing.uncommitted.has(1)) interrupt();
      else await parked(signal);
    };
    const outcome = await quiet(() => runner.run("main"));
    assert.equal(state.jobs[1].status, "approved");
    assert.equal(state.jobs[1].attention, undefined);
    assert.deepEqual(outcome.uncommitted, [{ number: 1, paths: [] }]);
    assert.equal(state.jobs[2], undefined);
    assert.equal(repo.git("rev-parse", "main"), before);
    assert.deepEqual(outcome.landed, []);
    assert.deepEqual(outcome.attention, []);
  } finally {
    rmSync(repo.top, { recursive: true, force: true });
  }
});

test("a local run on hold stops at approved and does not unblock dependents", async () => {
  const { runner, state, events, tracker } = fixture({ forge: "none" });
  tracker.issues = async () => [issue(1), issue(2)];
  tracker.blocked = async (item, landed) => item.number === 2 && !landed!(1);
  const outcome = await runner.run("main");
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[2], undefined);
  assert.ok(
    !events.some((event) => event[0] === "poll" || event[0] === "open"),
  );
  assert.deepEqual(outcome.waiting, [{ number: 1, ref: "toddler/issue-1" }]);
});
