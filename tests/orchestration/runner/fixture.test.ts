import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

// An over-cap command test wrote a 50 MiB stage log into the folder above the checkout on every run and never
// removed it: a test run must leave no stage log behind.
test("a stage log written under the fixture's default runner root is gone once the test process exits", () => {
  const script = `
    import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    import { fixture } from ${JSON.stringify(new URL("../../runner-fixture.ts", import.meta.url).href)};
    const { runner } = fixture();
    mkdirSync(join(runner.root, ".sandcastle/logs"), { recursive: true });
    writeFileSync(join(runner.root, ".sandcastle/logs/issue-1.log"), "# pass 12");
    const logs = readdirSync(join(runner.root, ".sandcastle/logs"));
    console.log(JSON.stringify({ root: runner.root, logs }));`;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const { root, logs } = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
  assert.equal(logs.length, 1);
  assert.equal(existsSync(root), false);
});
