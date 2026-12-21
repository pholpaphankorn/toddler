import test from "node:test";
import assert from "node:assert/strict";
import { loopFlags, selectLoops } from "../../../src/domain/config/index.ts";
import { fixture } from "../../runner-fixture.ts";

// A fake run with the loops the arguments select; reads back which loops started.
async function started(argv: string[], enabled = ["implement-review"]) {
  const { runner } = fixture(
    { loops: enabled },
    { loops: selectLoops(enabled, loopFlags(argv)) },
  );
  return (await runner.run("main")).loops;
}

test("no flag runs every enabled loop", async () => {
  assert.deepEqual(await started([]), ["implement-review"]);
});

test("--loop runs the named loop alone, and repeating it runs each", async () => {
  assert.deepEqual(await started(["--loop", "implement-review"]), [
    "implement-review",
  ]);
  assert.deepEqual(
    await started(["--loop", "implement-review", "--loop=implement-review"]),
    ["implement-review"],
  );
  assert.deepEqual(
    await started(["--loop=testing"], ["implement-review", "testing"]),
    ["testing"],
  );
  assert.deepEqual(loopFlags(["--loop", "a", "--loop=b"]), ["a", "b"]);
});

test("an unknown loop name is refused with the valid names", () => {
  assert.throws(
    () => selectLoops(["implement-review"], ["nope"]),
    /Unknown loop "nope".*implement-review/,
  );
  assert.throws(
    () => loopFlags(["--loop"]),
    /valid loops are implement-review/,
  );
});

test("a run holding no implement-review loop starts no issue", async () => {
  const { runner, state, tracker } = fixture({}, { loops: [] });
  tracker.issues = async () => {
    throw new Error("tracker read");
  };
  const outcome = await runner.run("main");
  assert.deepEqual(outcome.loops, []);
  assert.deepEqual(state.jobs, {});
});
