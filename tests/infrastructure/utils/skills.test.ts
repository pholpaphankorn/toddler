import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  indexSkills,
  skillLinks,
} from "../../../src/infrastructure/utils/index.ts";
import { defaults, loadConfig } from "../../../src/domain/config/index.ts";

test("skill links expose only the selected names in both private home layouts", () => {
  const home = mkdtempSync(join(tmpdir(), "skill links '"));
  try {
    const folder = join(home, "source ' skill");
    mkdirSync(folder);
    writeFileSync(join(folder, "SKILL.md"), "fixture");
    const index = new Map([
      ["selected ' skill", folder],
      ["other", folder],
    ]);
    execFileSync("sh", ["-c", skillLinks(["selected ' skill"], index)], {
      env: { ...process.env, HOME: home },
    });
    for (const provider of [".claude", ".agents"]) {
      assert.equal(
        readFileSync(
          join(home, provider, "skills", "selected ' skill", "SKILL.md"),
          "utf8",
        ),
        "fixture",
      );
      assert.equal(existsSync(join(home, provider, "skills", "other")), false);
    }
    assert.throws(
      () => skillLinks(["../bad"], new Map([["../bad", folder]])),
      /Invalid skill name/,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("skill index uses frontmatter names, falls back to folder names, and rejects duplicates", () => {
  const root = mkdtempSync(join(tmpdir(), "skill-index-"));
  try {
    const add = (upstream: string, folder: string, content: string) => {
      const dir = join(root, upstream, folder);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), content);
      return dir;
    };
    const named = add(
      "one",
      "folder",
      "---\nname: custom # comment\n---\nbody\n",
    );
    const fallback = add("one", "fallback", "# No frontmatter\n");
    const empty = add(
      "one",
      "empty",
      "---\nname:\ndescription: A skill\n---\n",
    );
    const quoted = add("one", "quoted", '---\nname: "quoted # name"\n---\n');
    assert.equal(indexSkills(root).get("custom"), named);
    assert.equal(indexSkills(root).get("fallback"), fallback);
    assert.equal(indexSkills(root).get("empty"), empty);
    assert.equal(indexSkills(root).get("quoted # name"), quoted);
    add("two", "other", "---\nname: custom\n---\n");
    assert.throws(() => indexSkills(root), /Duplicate skill name "custom"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("skill overrides replace individual role defaults and reject unknown names", () => {
  const root = mkdtempSync(join(tmpdir(), "skill-config-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    const write = (skills: object) =>
      writeFileSync(
        join(root, ".sandcastle/config.json"),
        JSON.stringify({
          repository: "owner/repo",
          roles: Object.fromEntries(
            Object.entries(skills).map(([role, names]) => [
              role,
              { skills: names },
            ]),
          ),
        }),
      );
    write({ review: ["tdd"] });
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(loadConfig(root).roles).map(([role, settings]) => [
          role,
          settings.skills,
        ]),
      ),
      {
        implementation: defaults.roles.implementation.skills,
        review: ["tdd"],
        testing: defaults.roles.testing.skills,
        planning: defaults.roles.planning.skills,
        security: defaults.roles.security.skills,
        refactoring: defaults.roles.refactoring.skills,
      },
    );
    write({ implementation: [] });
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(loadConfig(root).roles).map(([role, settings]) => [
          role,
          settings.skills,
        ]),
      ),
      {
        implementation: [],
        review: defaults.roles.review.skills,
        testing: defaults.roles.testing.skills,
        planning: defaults.roles.planning.skills,
        security: defaults.roles.security.skills,
        refactoring: defaults.roles.refactoring.skills,
      },
    );
    write({ review: ["missing"] });
    assert.throws(
      () => loadConfig(root),
      /roles\.review\.skills: "missing" is not in vendor\/skills/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("testing role names its four skills and rejects an unknown one by name", () => {
  assert.deepEqual(defaults.roles.testing.skills, [
    "exploratory-testing",
    "bug-report",
    "diagnosing-bugs",
    "tdd",
  ]);
  assert.deepEqual(defaults.roles.implementation.skills, [
    "tdd",
    "diagnosing-bugs",
    "codebase-design",
    "ponytail",
  ]);
  assert.deepEqual(defaults.roles.review.skills, [
    "code-review",
    "ponytail-review",
    "codebase-design",
  ]);
  const root = mkdtempSync(join(tmpdir(), "testing-skills-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({
        repository: "owner/repo",
        roles: { testing: { skills: ["bug-reprt"] } },
      }),
    );
    assert.throws(
      () => loadConfig(root),
      /roles\.testing\.skills: "bug-reprt"/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planning role has its three skills and rejects bad settings with the path", () => {
  assert.deepEqual(defaults.roles.planning.skills, [
    "issue-planning",
    "dependency-assessment",
    "issue-validation",
  ]);
  const root = mkdtempSync(join(tmpdir(), "planning-skills-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    const load = (planning: unknown) => {
      writeFileSync(
        join(root, ".sandcastle/config.json"),
        JSON.stringify({ repository: "owner/repo", roles: { planning } }),
      );
      return loadConfig(root);
    };
    assert.deepEqual(
      load({ skills: ["issue-planning"] }).roles.planning.skills,
      ["issue-planning"],
    );
    assert.throws(
      () => load({ skills: ["nope"] }),
      /roles\.planning\.skills: "nope"/,
    );
    assert.throws(
      () => load({ efforts: { claude: "huge" } }),
      /roles\.planning\.efforts/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Spec 20 names the security role's skills; the maintainer chose the review role's models and effort for it.
test("security role has spec 20's five skills on the review role's models and effort", () => {
  assert.deepEqual(defaults.roles.security.skills, [
    "threat-model",
    "security-triage",
    "fp-check",
    "differential-review",
    "supply-chain-risk-auditor",
  ]);
  assert.deepEqual(
    defaults.roles.security.models,
    defaults.roles.review.models,
  );
  assert.deepEqual(
    defaults.roles.security.efforts,
    defaults.roles.review.efforts,
  );
  const root = mkdtempSync(join(tmpdir(), "security-skills-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    const load = (security: unknown) => {
      writeFileSync(
        join(root, ".sandcastle/config.json"),
        JSON.stringify({ repository: "owner/repo", roles: { security } }),
      );
      return loadConfig(root);
    };
    assert.deepEqual(load({}).roles.security.skills, [
      ...defaults.roles.security.skills,
    ]);
    assert.throws(
      () => load({ skills: ["fp-chek"] }),
      /roles\.security\.skills: "fp-chek"/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Spec 20 names the refactoring role's skills; like the security role, it keeps the review role's models and effort by default.
test("refactoring role has spec 20's four skills on the review role's models and effort, and a project may set it", () => {
  assert.deepEqual(defaults.roles.refactoring.skills, [
    "codebase-design",
    "to-tickets",
    "ponytail",
    "improve-codebase-architecture",
  ]);
  assert.deepEqual(
    defaults.roles.refactoring.models,
    defaults.roles.review.models,
  );
  assert.deepEqual(
    defaults.roles.refactoring.efforts,
    defaults.roles.review.efforts,
  );
  const root = mkdtempSync(join(tmpdir(), "refactoring-skills-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    const load = (refactoring: unknown) => {
      writeFileSync(
        join(root, ".sandcastle/config.json"),
        JSON.stringify({ repository: "owner/repo", roles: { refactoring } }),
      );
      return loadConfig(root);
    };
    assert.deepEqual(
      load({
        models: { claude: "claude-fable-5-2" },
        efforts: { claude: "high" },
      }).roles.refactoring,
      {
        skills: defaults.roles.refactoring.skills,
        models: {
          codex: defaults.roles.review.models.codex,
          claude: "claude-fable-5-2",
        },
        efforts: { codex: "medium", claude: "high" },
      },
    );
    assert.throws(
      () => load({ skills: ["improve-architecture"] }),
      /roles\.refactoring\.skills: "improve-architecture"/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bug-report lists the finding fields and exploratory-testing gives the three-part charter", () => {
  const index = indexSkills();
  const bug = readFileSync(join(index.get("bug-report")!, "SKILL.md"), "utf8");
  const fields = [...bug.matchAll(/^- \*\*(\w+)\*\*:/gm)].map((m) => m[1]);
  assert.deepEqual(fields, [
    "title",
    "steps",
    "expected",
    "actual",
    "environment",
    "evidence",
    "fingerprint",
  ]);
  const charter = readFileSync(
    join(index.get("exploratory-testing")!, "SKILL.md"),
    "utf8",
  );
  for (const part of ["Explore", "With", "To discover"])
    assert.match(charter, new RegExp(`^- \\*\\*${part}\\*\\*:`, "m"));
});
