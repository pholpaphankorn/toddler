import test from "node:test";
import assert from "node:assert/strict";
import { readFlags } from "../../../src/entry/cli/flags.ts";

// Intent: `toddler run` and `toddler plan` read their flags once, in one place (spec 24, item 6). These tests own what
// that reading returns; what a command does with it is owned by commands.test.ts.

test("a command line with no flag reads as no loop, no --for and no --json", () => {
  assert.deepEqual(readFlags([]), { loops: [], json: false });
});

test("--for reads the number after it, wherever it stands among the flags", () => {
  assert.deepEqual(readFlags(["--for", "30"]), {
    loops: [],
    forMinutes: 30,
    json: false,
  });
  assert.deepEqual(readFlags(["--json", "--loop", "testing", "--for", "90"]), {
    loops: ["testing"],
    forMinutes: 90,
    json: true,
  });
});

test("--for with no number after it still reads as given, so it is refused rather than ignored", () => {
  for (const args of [["--for"], ["--for", "soon"], ["--for", "--json"]]) {
    const flags = readFlags(args);
    assert.ok("forMinutes" in flags, args.join(" "));
    assert.ok(Number.isNaN(flags.forMinutes), args.join(" "));
  }
  assert.equal(readFlags(["--for", "0"]).forMinutes, 0);
});

test("every --loop name is read in the order written, in both spellings", () => {
  assert.deepEqual(
    readFlags(["--loop", "testing", "--loop=security", "--loop", "testing"])
      .loops,
    ["testing", "security", "testing"],
  );
});

test("--json reads as set only when written", () => {
  assert.equal(readFlags(["--json"]).json, true);
  assert.equal(readFlags(["--loop", "json"]).json, false);
});
