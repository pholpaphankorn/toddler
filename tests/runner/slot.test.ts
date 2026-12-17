import test from "node:test";
import assert from "node:assert/strict";
import { fixture, stub } from "../runner-fixture.ts";

// Runner.stage takes a machine slot before the stage runs and gives it back after, finder or not, failed or not.
for (const finder of [false, true]) {
  for (const fails of [false, true]) {
    test(`a ${finder ? "finder" : "issue"} stage holds a machine slot while it runs${fails ? " and releases it when it fails" : ""}`, async () => {
      const { runner } = fixture();
      const events: string[] = [];
      (runner as unknown as { acquireSlot: unknown }).acquireSlot = async (
        what: string,
      ) => {
        events.push(`acquire ${what}`);
        return () => events.push("release");
      };
      stub(runner).impl = async () => {
        events.push("run");
        if (fails) throw new Error("boom");
        return { sha: "", stdout: "", verification: "" };
      };
      const reservation = runner.scheduler.reserve("codex", "test");
      await runner
        .stage(
          { number: 7 } as never,
          "codex",
          "implementation",
          "",
          reservation,
          false,
          finder,
        )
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
