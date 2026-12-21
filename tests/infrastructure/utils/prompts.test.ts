import test from "node:test";
import assert from "node:assert/strict";
import {
  joinPrompts,
  projectPrompt,
  prompt,
  savedPrompt,
} from "../../../src/infrastructure/utils/index.ts";

// Spec 27: the loader reads the prompts in prompts/, so these tests read the shipped files.
test("a plain name is the file's text above its first heading, without the final newline", () => {
  assert.equal(
    prompt("review/instructions"),
    "Review the issue's complete diff against the exact base SHA supplied below.\n\nApprove only when the issue is met and verification is adequate. Report\nactionable correctness and regression findings.",
  );
  const rules = prompt("implementation/rules");
  assert.ok(rules.endsWith("SANDCASTLE_IMPLEMENTATION_COMPLETE"));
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
      trigger: "{{trigger}}",
    }),
    "Merge fix round 2 (trigger: {{trigger}}).",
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

test("a project's file and a saved note are read as they are", () => {
  assert.equal(projectPrompt("Own rules.\n"), "Own rules.\n");
  assert.equal(savedPrompt("Try again."), "Try again.");
});
