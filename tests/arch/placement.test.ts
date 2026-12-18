// Checks that each test folder under tests/ names a src folder, so a test sits in the folder for the code it covers.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { repo } from "./source.ts";

// Folders under tests/ that name no src folder: the architecture checks, the whole-run flows and the sample data.
const NOT_A_SRC_FOLDER = new Set(["arch", "fixtures", "flows"]);

/** Test folders whose name matches no folder under src/. */
export function placementProblems(root: string): string[] {
  return readdirSync(join(root, "tests"), { withFileTypes: true })
    .filter((e) => e.isDirectory() && !NOT_A_SRC_FOLDER.has(e.name))
    .filter((e) => !existsSync(join(root, "src", e.name)))
    .map((e) => `tests/${e.name} names no src folder`);
}

test("every test folder names a src folder", () => {
  assert.deepEqual(placementProblems(repo), []);
});

test("a test folder that names no src folder is caught; flows, fixtures and arch are not", () => {
  const root = mkdtempSync(join(tmpdir(), "placement-"));
  for (const path of [
    "src/runner/index.ts",
    "tests/runner/loop.test.ts",
    "tests/flows/whole.test.ts",
    "tests/fixtures/state.json",
    "tests/arch/rules.test.ts",
    "tests/nowhere/a.test.ts",
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), "\n");
  }
  assert.deepEqual(placementProblems(root), [
    "tests/nowhere names no src folder",
  ]);
});
