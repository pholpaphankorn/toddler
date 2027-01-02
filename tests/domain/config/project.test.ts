import { config } from "../../runner-fixture.ts";

import test from "node:test";
import assert from "node:assert/strict";

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import "../../../src/adapters/providers/index.ts";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults, loadConfig } from "../../../src/domain/config/index.ts";

test("project config overrides defaults, and must name a repository", () => {
  const root = mkdtempSync(join(tmpdir(), "toddler-config-"));
  try {
    assert.throws(() => loadConfig(root), /toddler init/);
    mkdirSync(join(root, ".sandcastle"));
    const write = (value: object) =>
      writeFileSync(
        join(root, ".sandcastle/config.json"),
        JSON.stringify(value),
      );
    write({ repository: "owner/repo" });
    assert.equal(loadConfig(root).install, "");
    assert.equal(loadConfig(root).format, "");
    write({ repository: "owner/repo", format: true });
    assert.throws(() => loadConfig(root), /"format"/);
    for (const value of [[], ["codex", "codex"], ["other"], "codex", null]) {
      write({ repository: "owner/repo", providers: value });
      assert.throws(() => loadConfig(root), /providers/);
    }
    for (const ranking of ["", null, "/absolute/path"]) {
      write({ repository: "owner/repo", ranking });
      assert.throws(() => loadConfig(root), /ranking/);
    }
    write({ repository: "owner/repo", install: ["npm ci"] });
    assert.throws(() => loadConfig(root), /"install"/);
    write({ repository: "not a repo" });
    assert.throws(() => loadConfig(root), /repository/);
    write({
      repository: "owner/repo",
      sleepAt: { codex: { weekly: 20 } },
      roles: {
        ...config.roles,
        implementation: { models: { claude: "a" } },
        review: { models: { claude: "b" } },
      },
    });
    const loaded = loadConfig(root);
    assert.deepEqual(loaded.sleepAt.codex, { fiveHour: 5, weekly: 20 });
    assert.deepEqual(loaded.sleepAt.claude, { fiveHour: 5, weekly: 10 });
    for (const sleepAt of [
      { other: { weekly: 10 } },
      { codex: { weekly: -1 } },
      { claude: { fiveHour: 101 } },
      { claude: { weekly: "10" } },
      { codex: { unknown: 1 } },
    ]) {
      write({ repository: "owner/repo", sleepAt });
      assert.throws(() => loadConfig(root), /sleepAt/);
    }
    assert.equal(loaded.roles.review.models.claude, "b");
    assert.equal(
      loaded.roles.review.models.codex,
      defaults.roles.review.models.codex,
    );
    assert.equal(loaded.issueLabel, defaults.issueLabel);
    assert.equal(loaded.adultLabel, "adult");
    write({ repository: "owner/repo", adultLabel: 1 });
    assert.throws(() => loadConfig(root), /invalid adultLabel/);
    assert.equal(loaded.issues, "forge");
    assert.equal(loaded.forge, "github");
    write({ forge: "none" });
    assert.equal(loadConfig(root).repository, "local");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a config that still sets verify is told the setting was removed and CI does this now", () => {
  const root = mkdtempSync(join(tmpdir(), "toddler-config-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    for (const verify of ["npm test", "", 5]) {
      writeFileSync(
        join(root, ".sandcastle/config.json"),
        JSON.stringify({ repository: "owner/repo", verify }),
      );
      assert.throws(
        () => loadConfig(root),
        (error: Error) =>
          /the verify setting was removed, and CI now does this/.test(
            error.message,
          ) && !/unknown setting/.test(error.message),
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Intent (TODD-165): the renamed stopAt and stopConditions keys, and any other key toddler does not know, are refused with a plain error and no hint about the new names.
test("a config key toddler does not know is refused as an unknown setting", () => {
  const root = mkdtempSync(join(tmpdir(), "toddler-config-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    for (const [key, value] of [
      ["stopAt", { codex: { weekly: 20 } }],
      ["stopConditions", [".sandcastle/stop.ts"]],
      ["sleepAtTypo", {}],
    ] as const) {
      writeFileSync(
        join(root, ".sandcastle/config.json"),
        JSON.stringify({ repository: "owner/repo", [key]: value }),
      );
      assert.throws(
        () => loadConfig(root),
        (error: Error) =>
          error.message.endsWith(`: unknown setting ${key}`) &&
          !/sleep/i.test(error.message.replace(key, "")),
      );
    }
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({
        repository: "owner/repo",
        sleepAt: { codex: { weekly: 20 } },
        sleepConditions: [],
        autoMerge: true,
        parentControl: {},
      }),
    );
    assert.equal(loadConfig(root).sleepAt.codex.weekly, 20);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
