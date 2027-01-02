// The stop control's two stops and its deadline, and the record of what is going on.
import test from "node:test";
import assert from "node:assert/strict";
import { defaults, type Config } from "../../../../src/domain/config/index.ts";
import {
  createActivity,
  createControl,
} from "../../../../src/orchestration/runner/control/index.ts";

const MIN = 60_000;
const controlled = (deadline?: number) =>
  createControl({
    project: {
      config: defaults as Config,
      clock: { now: () => 10 * MIN, wait: async () => {} },
    },
    terms: { deadline },
  });

test("a graceful stop leaves what only a forced one ends", () => {
  const control = controlled();
  control.stop();
  assert.equal(control.stopped, true);
  assert.equal(control.stopping.aborted, true);
  assert.equal(control.forced.aborted, false);
  control.forceStop();
  assert.equal(control.forced.aborted, true);
});

test("a stage fits when it ends by the deadline, and always without one", () => {
  const control = controlled(40 * MIN);
  assert.equal(control.fits(30), true);
  assert.equal(control.fits(31), false);
  assert.equal(control.lastStart(30), 10 * MIN);
  assert.equal(controlled().fits(10_000), true);
  assert.equal(controlled().lastStart(30), Infinity);
});

test("work, landings and a finder are busy until each ends, and every end counts", () => {
  const activity = createActivity();
  const endWork = activity.beginWork({ number: 1, title: "", labels: [] });
  const endLanding = activity.beginLanding(1);
  const endFinding = activity.beginFinding("toddler/finder-1");
  assert.equal(activity.busy, 3);
  endWork();
  assert.deepEqual([activity.working, activity.landing], [[], [1]]);
  assert.equal(activity.isBusy(1), true, "still landing");
  endLanding();
  assert.equal(activity.isBusy(1), false);
  assert.equal(activity.finding, true);
  assert.equal(activity.findingBranch, "toddler/finder-1");
  endFinding();
  assert.equal(activity.finding, false);
  assert.equal(activity.findingBranch, undefined);
  assert.deepEqual([activity.busy, activity.ended], [0, 3]);
});
