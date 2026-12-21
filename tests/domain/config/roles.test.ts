import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaults,
  loadConfig,
  modelsForProvider,
} from "../../../src/domain/config/index.ts";

test("role overrides merge by role, field and provider", () => {
  const root = mkdtempSync(join(tmpdir(), "roles-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({
        repository: "owner/repo",
        roles: { review: { models: { claude: "x" } } },
      }),
    );
    const config = loadConfig(root);
    assert.deepEqual(
      config.roles.implementation,
      defaults.roles.implementation,
    );
    assert.deepEqual(config.roles.review, {
      skills: defaults.roles.review.skills,
      models: { codex: "gpt-6.2-sol", claude: "x" },
      efforts: defaults.roles.review.efforts,
    });
    assert.deepEqual(modelsForProvider(config, "claude"), [
      "claude-sonnet-5-5",
      "x",
      defaults.roles.testing.models.claude as string,
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("role prompt paths load from the project and reject invalid files", () => {
  const root = mkdtempSync(join(tmpdir(), "role-prompt-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    const write = (prompt: unknown) =>
      writeFileSync(
        join(root, ".sandcastle/config.json"),
        JSON.stringify({
          repository: "owner/repo",
          roles: { review: { prompt } },
        }),
      );
    writeFileSync(join(root, "review.md"), "Custom review");
    write("review.md");
    assert.equal(loadConfig(root).roles.review.prompt, "review.md");
    assert.equal(loadConfig(root).roles.implementation.prompt, undefined);
    writeFileSync(join(root, "empty.md"), " \n");
    for (const prompt of [null, 42, "", "  ", "missing.md", "empty.md"]) {
      write(prompt);
      assert.throws(() => loadConfig(root), /roles\.review\.prompt/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("role settings validate paths", () => {
  const root = mkdtempSync(join(tmpdir(), "roles-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    const write = (settings: object) =>
      writeFileSync(
        join(root, ".sandcastle/config.json"),
        JSON.stringify({ repository: "owner/repo", ...settings }),
      );
    for (const [settings, path] of [
      [{ roles: { other: {} } }, /roles\.other/],
      [{ roles: { review: { prompt: "x" } } }, /roles\.review\.prompt/],
      [
        { roles: { review: { models: { claud: "x" } } } },
        /roles\.review\.models\.claud/,
      ],
      [
        { roles: { review: { models: { claude: " " } } } },
        /roles\.review\.models\.claude/,
      ],
      [
        { roles: { review: { models: { claude: 2 } } } },
        /roles\.review\.models\.claude/,
      ],
      [
        { roles: { review: { models: { claude: [] } } } },
        /roles\.review\.models\.claude/,
      ],
      [
        { roles: { review: { models: { claude: ["a", "a"] } } } },
        /roles\.review\.models\.claude/,
      ],
      [
        { roles: { review: { models: { claude: ["a", 2] } } } },
        /roles\.review\.models\.claude/,
      ],
      [{ roles: { review: { skills: [2] } } }, /roles\.review\.skills/],
      [
        { roles: { review: { efforts: { codex: "max" } } } },
        /roles\.review\.efforts\.codex/,
      ],
      [
        { roles: { review: { efforts: { claud: "low" } } } },
        /roles\.review\.efforts\.claud/,
      ],
      [{ roles: { review: { efforts: "low" } } }, /roles\.review\.efforts/],
      [{ roles: { review: { skills: ["missing"] } } }, /roles\.review\.skills/],
    ] as const) {
      write(settings);
      assert.throws(() => loadConfig(root), path);
    }
    write({
      roles: {
        implementation: { skills: [] },
        review: { models: { codex: "same", claude: "same" } },
      },
    });
    const config = loadConfig(root);
    assert.deepEqual(config.roles.implementation.skills, []);
    assert.deepEqual(config.roles.review.skills, defaults.roles.review.skills);
    assert.deepEqual(
      modelsForProvider(
        {
          roles: {
            ...config.roles,
            implementation: {
              ...config.roles.implementation,
              models: { codex: "same", claude: "same" },
            },
          },
        },
        "codex",
      ),
      ["same", defaults.roles.testing.models.codex as string],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("role efforts default to medium and merge per provider", () => {
  const root = mkdtempSync(join(tmpdir(), "roles-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({
        repository: "owner/repo",
        roles: {
          implementation: { efforts: { claude: "max" } },
          review: { efforts: { codex: "xhigh" } },
        },
      }),
    );
    const config = loadConfig(root);
    assert.deepEqual(config.roles.implementation.efforts, {
      codex: "medium",
      claude: "max",
    });
    assert.deepEqual(config.roles.review.efforts, {
      codex: "xhigh",
      claude: "medium",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
