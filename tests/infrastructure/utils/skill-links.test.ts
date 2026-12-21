import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillLinks } from "../../../src/infrastructure/utils/index.ts";

// Issue 273: its end-to-end test ran the finder's setup twice in one home, and
// the second run left a link inside toddler's own skills folder.
test("linking skills again into the same home writes nothing into the skill folder", () => {
  const root = mkdtempSync(join(tmpdir(), "skill-relink-"));
  try {
    const home = join(root, "home");
    const folder = join(root, "skills", "exploratory-testing");
    mkdirSync(home);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), "fixture");
    const link = () =>
      spawnSync(
        "sh",
        [
          "-c",
          skillLinks(
            ["exploratory-testing"],
            new Map([["exploratory-testing", folder]]),
          ),
        ],
        { env: { ...process.env, HOME: home } },
      );
    assert.equal(link().status, 0);
    link();
    assert.deepEqual(readdirSync(folder), ["SKILL.md"]);
    for (const provider of [".claude", ".agents"])
      assert.equal(
        readlinkSync(join(home, provider, "skills", "exploratory-testing")),
        folder,
      );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
