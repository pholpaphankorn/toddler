import test from "node:test";
import { savedPrompt } from "../../../../src/infrastructure/utils/index.ts";
import assert from "node:assert/strict";
import { fixture } from "../../../runner-fixture.ts";

// A run's stage call takes a machine slot before the stage runs and gives it back after, finder or not, failed or not.
for (const finder of [false, true]) {
  for (const fails of [false, true]) {
    test(`a ${finder ? "finder" : "issue"} stage holds a machine slot while it runs${fails ? " and releases it when it fails" : ""}`, async () => {
      const events: string[] = [];
      const { runner, fakeStage } = fixture(
        {},
        {
          acquireSlot: async (what: string) => {
            events.push(`acquire ${what}`);
            return () => events.push("release");
          },
        },
      );
      fakeStage.impl = async () => {
        events.push("run");
        if (fails) throw new Error("boom");
        return { sha: "", stdout: "", verification: "" };
      };
      const reservation = runner.agents.scheduler.reserve("codex", "test");
      await runner.agents
        .stage({
          job: { number: 7 } as never,
          role: "implementation",
          prompt: savedPrompt(""),
          reservation,
          finder,
        })
        .catch(() => {});
      reservation.release();
      assert.deepEqual(events.slice(0, 2), [
        finder ? "acquire finder implementation" : "acquire #7 implementation",
        "run",
      ]);
      assert.equal(events.at(-1), "release");
      assert.equal(events.filter((e) => e === "release").length, 1);
    });
  }
}
