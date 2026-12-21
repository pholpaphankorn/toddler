import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  joinPrompts,
  projectInstructions,
  prompt,
  savedPrompt,
} from "../../../src/infrastructure/utils/index.ts";
import { parseSections } from "../../../src/infrastructure/utils/prompts.ts";

// Spec 27: the loader reads the prompts in prompts/, so these tests read the shipped files.
test("a plain name is the file's text above its first heading, without the final newline", () => {
  assert.equal(
    prompt("review/instructions"),
    "Review the issue's complete diff against the exact base SHA supplied below.\n\nApprove only when the issue is met and verification is adequate. Report\nactionable correctness and regression findings.",
  );
  const rules = prompt("implementation/rules", { doneMarker: "DONE" });
  assert.ok(rules.endsWith("DONE"));
  assert.ok(!rules.includes("Resolve these review findings"));
});

test("file#section is one section, ending before the blank line that precedes the next heading", () => {
  assert.equal(
    prompt("implementation/rules#continue"),
    "Continue any existing changes on this branch; do not discard prior progress.",
  );
  assert.equal(
    prompt("shared-skill-files#codex", { skills: "[$tdd](/a/SKILL.md)" }),
    "Load these skills: [$tdd](/a/SKILL.md)",
  );
});

test("a placeholder takes its value, a number too, and a value is never read as a placeholder", () => {
  assert.equal(
    prompt("implementation/rules#merge-fix", {
      round: 2,
      trigger: "{{round}}",
    }),
    "Merge fix round 2 (trigger: {{round}}).",
  );
});

test("a placeholder without a value throws", () => {
  assert.throws(
    () => prompt("shared-retry-notes#switched-branch"),
    /no value for \{\{branch\}\}/,
  );
});

test("a value without a placeholder throws", () => {
  assert.throws(
    () => prompt("implementation/rules#continue", { branch: "main" }),
    /no \{\{branch\}\} for its value/,
  );
});

test("a missing file and a missing section throw", () => {
  assert.throws(
    () => prompt("nowhere/rules"),
    /No prompt file prompts\/nowhere\/rules\.md/,
  );
  assert.throws(
    () => prompt("review/rules#nothing"),
    /No prompt review\/rules#nothing/,
  );
});

test("joinPrompts skips empty parts and puts the end after the last one", () => {
  const a = savedPrompt("a");
  const b = savedPrompt("b");
  assert.equal(
    joinPrompts([a, undefined, savedPrompt(""), b], "\n", "\n"),
    "a\nb\n",
  );
  assert.equal(joinPrompts([]), "");
  assert.equal(joinPrompts([a, b]), "a\n\nb");
});

test("a saved note is read as it is", () => {
  assert.equal(savedPrompt("Try again."), "Try again.");
});

// The README: roles.<role>.prompt names a project file that replaces the role's bundled instructions.
test("a project's instructions file is its text without the final newline, nothing in it filled, and none when the role sets no file", async () => {
  const root = mkdtempSync(join(tmpdir(), "project-instructions-"));
  try {
    mkdirSync(join(root, ".sandcastle/prompts"), { recursive: true });
    writeFileSync(
      join(root, ".sandcastle/prompts/review.md"),
      "Review against `{{baseSha}}` as written.\n\nKeep it short.\n",
    );
    assert.equal(
      await projectInstructions(root, ".sandcastle/prompts/review.md"),
      "Review against `{{baseSha}}` as written.\n\nKeep it short.",
    );
    assert.equal(await projectInstructions(root, undefined), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a value the caller inherits is not a value it supplied", () => {
  const inherited = Object.create({ branch: "main" }) as Record<string, string>;
  assert.throws(
    () => prompt("shared-retry-notes#switched-branch", inherited),
    /no value for \{\{branch\}\}/,
  );
});

test("a file read that fails for another reason than a missing file keeps its own error", () => {
  assert.throws(
    () => prompt("review/instructions.md/below"),
    (error: NodeJS.ErrnoException) => error.code === "ENOTDIR",
  );
});

test("a heading repeated in one file throws instead of hiding the earlier text", () => {
  assert.throws(
    () => parseSections("## a\nOne.\n\n## a\nTwo.\n", "twice"),
    /prompts\/twice\.md repeats ## a/,
  );
  assert.deepEqual(
    [...parseSections("Top.\n\n## a\nOne.\n\n## b\nTwo.\n", "x")],
    [
      ["", "Top."],
      ["a", "One."],
      ["b", "Two."],
    ],
  );
});
