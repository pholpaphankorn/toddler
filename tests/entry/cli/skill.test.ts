import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const main = fileURLToPath(new URL("../../../src/main.ts", import.meta.url));
const vendored = fileURLToPath(
  new URL(
    "../../../vendor/skills/mattpocock-skills/to-spec/SKILL.md",
    import.meta.url,
  ),
);
const run = (...args: string[]) =>
  spawnSync(process.execPath, [main, "skill", ...args], {
    cwd: mkdtempSync(join(tmpdir(), "skill-cmd-")),
    encoding: "utf8",
  });

test("toddler skill prints a bundled skill without a config", () => {
  const result = run("to-spec");
  assert.equal(result.status, 0);
  assert.equal(result.stdout, readFileSync(vendored, "utf8"));
});

test("toddler skill with an unknown or missing name lists bundled skills", () => {
  for (const args of [["nope"], []]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /to-spec/);
    assert.match(result.stderr, /to-tickets/);
  }
});
