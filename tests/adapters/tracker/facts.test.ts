// Pins the facts each issue source states, which replaced the issues-setting comparisons in the runner and the CLI. The values are the ones those comparisons gave before the move.
import test from "node:test";
import assert from "node:assert/strict";
import { trackerFacts } from "../../../src/adapters/tracker/index.ts";

test("forge issues live on the forge; files issues do not", () => {
  assert.equal(trackerFacts.forge.onForge, true);
  assert.equal(trackerFacts.files.onForge, false);
});
