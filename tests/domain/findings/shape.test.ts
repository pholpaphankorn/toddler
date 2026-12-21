import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadState, saveState } from "../../../src/domain/jobs/index.ts";
import { checkFindings } from "../../../src/domain/findings/index.ts";

const finding = () => ({
  title: "A defect",
  kind: "bug",
  severity: "high",
  fingerprint: {
    role: "testing",
    rule: "checkout",
    file: "src/a.ts",
    symbol: "run",
  },
  steps: ["Run the test"],
  expected: { path: "README.md", quote: "It works" },
  actual: "It fails",
  environment: { commit: "abc", node: "22", git: "2", macos: "15" },
  evidence: "failure",
  acceptance: ["A test reproduces the failure"],
  handsOn: false,
  adult: false,
  askBefore: "none",
});

test("required fields, fingerprint, evidence and decision are checked before accepting a block", () => {
  const base = finding();
  const invalid: unknown[] = [
    ...Object.keys(base).map((key) => ({ ...base, [key]: undefined })),
    ...Object.keys(base.fingerprint).map((key) => ({
      ...base,
      fingerprint: { ...base.fingerprint, [key]: " " },
    })),
    { ...base, expected: { path: "README.md", quote: "" } },
    { ...base, environment: { ...base.environment, git: "" } },
    { ...base, evidence: Array(41).fill("line").join("\n") },
    { ...base, askBefore: "unknown" },
    {
      ...base,
      decision: {
        question: "Choose?",
        options: ["one"],
        recommendation: "one",
      },
    },
    {
      ...base,
      decision: {
        question: "Choose?",
        options: ["one", "two"],
        recommendation: "",
      },
    },
    { ...base, fingerprint: { ...base.fingerprint, role: "security" } },
  ];
  const state: import("../../../src/domain/jobs/index.ts").State = {
    repository: "repo",
    jobs: {},
  };
  for (const value of invalid)
    assert.deepEqual(checkFindings(block(value), state), []);
  assert.equal(state.droppedFindings, invalid.length);
  assert.deepEqual(
    checkFindings(
      block({
        ...base,
        evidence: Array(40).fill("line").join("\n"),
        askBefore: "outside-repository",
        decision: {
          question: "Choose?",
          options: ["one", "two"],
          recommendation: "one",
        },
      }),
      state,
    ).length,
    1,
  );
  assert.equal(
    checkFindings(
      block({
        ...base,
        fingerprint: { ...base.fingerprint, role: "security" },
        private: false,
      }),
      state,
    ).length,
    1,
  );
  const dir = mkdtempSync(join(tmpdir(), "finding-shape-"));
  try {
    const path = join(dir, "state.json");
    saveState(path, state);
    assert.equal(loadState(path, "repo").droppedFindings, invalid.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("malformed or multiple blocks are discarded", () => {
  const state: import("../../../src/domain/jobs/index.ts").State = {
    repository: "repo",
    jobs: {},
  };
  for (const text of [
    "",
    "<sandcastle-findings>{</sandcastle-findings>",
    block(finding()) + block(finding()),
  ]) {
    assert.deepEqual(checkFindings(text, state), []);
  }
  assert.equal(state.droppedFindings, 3);
});
const block = (value: unknown) =>
  `<sandcastle-findings>${JSON.stringify({ findings: [value] })}</sandcastle-findings>`;

test("finding blocks pass shape validation or are dropped and counted", () => {
  const state: import("../../../src/domain/jobs/index.ts").State = {
    repository: "repo",
    jobs: {},
  };
  const valid = finding();
  assert.deepEqual(checkFindings(block(valid), state), [valid]);
  assert.deepEqual(checkFindings(block({ ...valid, title: "" }), state), []);
  assert.equal(state.droppedFindings, 1);
});

test("closing tags inside JSON strings do not end the findings block", () => {
  const state: import("../../../src/domain/jobs/index.ts").State = {
    repository: "repo",
    jobs: {},
  };
  const value = {
    ...finding(),
    evidence: "Text </sandcastle-findings> inside evidence",
  };
  assert.deepEqual(checkFindings(block(value), state), [value]);
  assert.deepEqual(checkFindings(block(value) + block(finding()), state), []);
  assert.equal(state.droppedFindings, 1);
});

test("prose mentioning the tag around a valid block does not drop it", () => {
  const state: import("../../../src/domain/jobs/index.ts").State = {
    repository: "repo",
    jobs: {},
  };
  const valid = finding();
  const text =
    "I will end with a <sandcastle-findings> block.\n" +
    block(valid) +
    "\nThat was the <sandcastle-findings> block.";
  assert.deepEqual(checkFindings(text, state), [valid]);
  assert.equal(state.droppedFindings, undefined);
});

test("newline-terminated evidence counts actual lines including internal blanks", () => {
  const state: import("../../../src/domain/jobs/index.ts").State = {
    repository: "repo",
    jobs: {},
  };
  const value = {
    ...finding(),
    evidence: Array(39).fill("line").join("\n") + "\n\n",
  };
  assert.deepEqual(checkFindings(block(value), state), [value]);
  assert.deepEqual(
    checkFindings(
      block({ ...value, evidence: value.evidence + "line\n" }),
      state,
    ),
    [],
  );
  assert.equal(state.droppedFindings, 1);
});

test("multiline expected quotes and nonboolean private flags are dropped", () => {
  const state: import("../../../src/domain/jobs/index.ts").State = {
    repository: "repo",
    jobs: {},
  };
  for (const value of [
    { ...finding(), expected: { path: "README.md", quote: "one\ntwo" } },
    { ...finding(), private: "false" },
  ])
    assert.deepEqual(checkFindings(block(value), state), []);
  assert.equal(state.droppedFindings, 2);
});
