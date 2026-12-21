// Spec 26's accepted layer-folder plan requires static runtime URLs to name files.
// Checks that static relative new URL paths in source files resolve to files.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { repo, sources } from "./source.ts";

const RELATIVE_URL = /new URL\(\s*(["'`])(\.{1,2}\/[^"'`$]*)/g;

export function runtimePathProblems(root: string): string[] {
  return sources(join(root, "src")).flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(RELATIVE_URL)]
      .map((match) => match[2]!)
      .filter((path) => !existsSync(resolve(dirname(file), path)))
      .map((path) => `${file} builds a missing runtime path ${path}`),
  );
}

test("every static relative new URL path in source names an existing file", () => {
  assert.deepEqual(runtimePathProblems(repo), []);
});

test("a missing runtime file is caught", () => {
  const root = mkdtempSync(join(tmpdir(), "runtime-paths-"));
  const source = join(root, "src/domain/timing/history.ts");
  mkdirSync(dirname(source), { recursive: true });
  writeFileSync(
    source,
    '// Owns history.\nnew URL("../../package.json", import.meta.url);\n',
  );
  assert.deepEqual(runtimePathProblems(root), [
    `${source} builds a missing runtime path ../../package.json`,
  ]);
});
