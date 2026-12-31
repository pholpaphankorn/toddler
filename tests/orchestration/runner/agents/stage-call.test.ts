import test from "node:test";
import { savedPrompt } from "../../../../src/infrastructure/utils/index.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, fixture, usage } from "../../../runner-fixture.ts";
import { fakeClock } from "../../../fakes.ts";
import type { Job } from "../../../../src/orchestration/runner/index.ts";
import { Quotas } from "../../../../src/domain/quota/index.ts";
import { providerAdapters } from "../../../../src/adapters/providers/index.ts";
import {
  FINDER_MINUTES,
  StageCancelled,
  StageFailure,
} from "../../../../src/orchestration/stage/index.ts";

// Intent: the rules of a stage call under a reservation stay as they were while the call moves to its own file
// (spec 24, item 6). These two rules had no test: removing either one left the whole suite passing.
const MIN = 60_000;
const job = { number: 7, reviewRounds: 0 } as Job;

for (const { what, finder, needs } of [
  { what: "an issue stage", finder: false, needs: config.stageTimeoutMinutes },
  { what: "a finder stage", finder: true, needs: FINDER_MINUTES },
]) {
  test(`${what} is cancelled, not started, once its ${needs} minutes no longer fit before the deadline`, async () => {
    for (const [left, starts] of [
      [needs - 1, false],
      [needs + 1, true],
    ] as const) {
      const clock = fakeClock();
      const { runner, fakeStage } = fixture(
        {},
        { clock, deadline: clock.now() + left * MIN },
      );
      let started = false;
      fakeStage.impl = async () => {
        started = true;
        return { sha: "", stdout: "", verification: "" };
      };
      const reservation = runner.agents.scheduler.reserve("codex", "test");
      const stage = runner.agents.stage({
        job,
        role: "implementation",
        prompt: savedPrompt(""),
        reservation,
        finder,
      });
      if (starts) await stage;
      else await assert.rejects(stage, StageCancelled);
      reservation.release();
      assert.equal(started, starts, `${left} minutes left`);
    }
  });
}

test("a stage that ends cancelled, at a usage limit or on a failed login closes its timing record with that outcome", async () => {
  const path = join(
    mkdtempSync(join(tmpdir(), "toddler-stage-call-")),
    "timing.jsonl",
  );
  const { runner, fakeStage } = fixture(
    {},
    { timingPath: path, quotas: new Quotas(config, async () => usage(50)) },
  );
  const loginFailed = new StageFailure("exited with code 1");
  loginFailed.login = true;
  // The renewal a failed login asks for fails, so the stage is not tried again.
  const renewLogin = providerAdapters.codex.renewLogin;
  providerAdapters.codex.renewLogin = async () => false;
  try {
    for (const error of [
      new StageCancelled(),
      new StageFailure("usage limit reached", undefined, {}),
      loginFailed,
    ]) {
      fakeStage.impl = async () => {
        throw error;
      };
      const reservation = runner.agents.scheduler.reserve("codex", "test");
      await assert.rejects(
        runner.agents.stage({
          job,
          role: "implementation",
          prompt: savedPrompt(""),
          reservation,
        }),
      );
      reservation.release();
    }
  } finally {
    providerAdapters.codex.renewLogin = renewLogin;
  }
  assert.deepEqual(
    readFileSync(path, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((line) => line.event === "stage-end")
      .map((line) => line.outcome),
    ["cancelled", "limited", "login-failed"],
  );
});
