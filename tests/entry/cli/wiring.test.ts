import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config as fixtureConfig } from "../../runner-fixture.ts";
import { runnerFor, wire } from "../../../src/entry/cli/wiring.ts";

// Intent: the flags a command reads once reach the run it builds (spec 24, item 6). No command line prints the
// loops a run holds, so this reads them from the handle the shared wiring makes.
const repo = realpathSync(mkdtempSync(join(tmpdir(), "toddler-wiring-")));
after(() => rmSync(repo, { recursive: true, force: true }));
mkdirSync(join(repo, ".sandcastle"));
const config = {
  ...fixtureConfig,
  forge: "none" as const,
  loops: ["implement-review", "testing"],
};

const held = async (...args: string[]) =>
  runnerFor(await wire(repo, config, args), {}).control.loops;

test("the Runner a command builds holds the loops its --loop flags name", async () => {
  assert.deepEqual(await held("--loop", "testing"), ["testing"]);
  assert.deepEqual(await held("--loop=security", "--loop", "testing"), [
    "security",
    "testing",
  ]);
});

test("with no --loop flag the Runner a command builds holds every loop the config enables", async () => {
  assert.deepEqual(await held(), ["implement-review", "testing"]);
});
