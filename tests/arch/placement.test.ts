// Spec 26's approved test-layout rule maps tests/<layer>/<job>/ to src/<layer>/<job>/.
// Checks that nested test folders mirror the corresponding source job folders.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { repo } from "./source.ts";

const EXCLUDED = new Set(["arch", "fixtures", "flows"]);

export function placementProblems(root: string): string[] {
  const tests = join(root, "tests");
  const source = join(root, "src");
  const walk = (folder: string, relative: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      if (!entry.isDirectory()) return [];
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (EXCLUDED.has(path.split("/")[0]!)) return [];
      const correspondingSource = join(source, path);
      return [
        ...(existsSync(correspondingSource)
          ? []
          : [`tests/${path} names no src folder`]),
        ...walk(join(folder, entry.name), path),
      ];
    });
  return walk(tests, "");
}

test("every nested test folder mirrors a source job folder", () => {
  assert.deepEqual(placementProblems(repo), []);
});

test("a test folder with no matching nested source folder is caught", () => {
  const root = mkdtempSync(join(tmpdir(), "placement-"));
  for (const path of [
    "src/domain/timing/index.ts",
    "tests/domain/timing/history.test.ts",
    "tests/domain/old-timing/history.test.ts",
    "tests/flows/whole.test.ts",
    "tests/fixtures/state.json",
    "tests/arch/rules.test.ts",
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), "\n");
  }
  assert.deepEqual(placementProblems(root), [
    "tests/domain/old-timing names no src folder",
  ]);
});
