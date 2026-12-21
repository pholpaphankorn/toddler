import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  logTail,
  logTails,
  fence,
  verifyTail,
} from "../../../src/infrastructure/utils/index.ts";

const lines = (n: number) =>
  Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

const secrets = [
  "ghp_" + "a".repeat(36),
  "gho_" + "a".repeat(36),
  "ghs_" + "a".repeat(36),
  "github_pat_" + "A1_".repeat(20),
  "glpat-" + "a1-".repeat(10),
  "sk-ant-api03-" + "aB1_-".repeat(6),
  "sk-" + "aB1".repeat(10),
  "AKIA" + "ABCDEFGH12345678",
  "xoxb-123456789012-abcdefghij",
  "xoxp-123456789012-abcdefghij",
  "Authorization: Bearer abc.def-ghi",
  "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----",
];

const cases: [string, string, (out: string) => void][] = [
  [
    "ANSI and control characters",
    "\x1b[31mred\x1b[0m\x07 a\tb\x00",
    (out) => assert.equal(out, "red a\tb"),
  ],
  [
    "\\r redraws keep the last text",
    "10%\r50%\r100% done\nnext",
    (out) => assert.equal(out, "100% done\nnext"),
  ],
  [
    "gh prefix",
    "build\tRun tests\t2024-05-01T10:11:12.1234567Z boom",
    (out) => assert.equal(out, "boom"),
  ],
  [
    "GitLab section markers",
    "section_start:1700000000:step_script\r\x1b[0K\x1b[36;1mRunning\x1b[0;m\nsection_end:1700000001:step_script\r\x1b[0K",
    (out) => assert.equal(out, "Running"),
  ],
  [
    "line cap",
    lines(250),
    (out) => {
      const rows = out.split("\n");
      assert.equal(rows[0], "[… 50 earlier lines cut]");
      assert.equal(rows.length, 201);
      assert.equal(rows[1], "line 51");
    },
  ],
  [
    "byte cap on a multibyte character",
    "é".repeat(10000),
    (out) => {
      assert.ok(Buffer.byteLength(out) <= 16 * 1024);
      assert.ok(!out.includes("�"));
      assert.match(out, /^é+$/);
    },
  ],
  [
    "byte cap drops whole lines",
    Array.from({ length: 200 }, () => "x".repeat(199)).join("\n"),
    (out) => {
      const [head, ...rest] = out.split("\n");
      assert.match(head!, /^\[… \d+ earlier lines cut\]$/);
      assert.ok(Buffer.byteLength(rest.join("\n")) <= 16 * 1024);
      assert.ok(rest.every((l) => l.length === 199));
    },
  ],
  ...secrets.map((secret): [string, string, (out: string) => void] => [
    `redacts ${secret.slice(0, 12).replace(/\n/g, " ")}`,
    `before ${secret} after`,
    (out) => assert.equal(out, "before [redacted] after"),
  ]),
  [
    "a SHA is not redacted",
    "commit 14ae03bd7dca15a104cb8e5b9b7afb6147e21551",
    (out) =>
      assert.equal(out, "commit 14ae03bd7dca15a104cb8e5b9b7afb6147e21551"),
  ],
];
for (const [name, input, check] of cases)
  test(`logTail: ${name}`, () => check(logTail(input)));

test("verify output keeps early failures, redacts secrets, and retains the summary", () => {
  const input = [
    "not ok 1 - early failure",
    "  ---",
    `  error: ${secrets[0]}`,
    "  at: example.ts:4:2",
    "  ...",
    lines(3000),
    "# fail 1",
  ].join("\n");
  const result = verifyTail(input);
  assert.match(
    result,
    /^not ok 1 - early failure\n  ---\n  error: \[redacted\]\n  at: example.ts:4:2\n  \.\.\./,
  );
  assert.ok(result.endsWith("# fail 1"));
  assert.ok(Buffer.byteLength(result) <= 16 * 1024);
  assert.ok(result.split("\n").length <= 200);
});

test("verify output keeps the first failure blocks within its limits and counts omitted blocks", () => {
  const input = [
    ...Array.from(
      { length: 250 },
      (_, i) => `not ok ${i + 1} - failed\n  ---\n  error: boom\n  ...`,
    ),
    "# fail 250",
  ].join("\n");
  const result = verifyTail(input);
  assert.match(result, /^not ok 1 - failed\n  ---/);
  assert.match(result, /\[… \d+ more failure blocks cut\]/);
  assert.ok(result.endsWith("# fail 250"));
  assert.ok(Buffer.byteLength(result) <= 16 * 1024);
  assert.ok(result.split("\n").length <= 200);
});

test("verify output without failures keeps the existing tail unchanged", () => {
  const input = `${lines(3000)}\n${secrets[0]}`;
  assert.equal(
    verifyTail(input),
    [
      "[… 2801 earlier lines cut]",
      ...Array.from({ length: 199 }, (_, i) => `line ${i + 2802}`),
      "[redacted]",
    ].join("\n"),
  );
});

test("verify keeps multiline diagnostics containing an indented YAML marker", () => {
  const input = [
    "not ok 1 - multiline",
    "  ---",
    "  error: |-",
    "    before",
    "    ...",
    "    after",
    "  stack: location.ts:5",
    "  ...",
    lines(3000),
    "# fail 1",
  ].join("\n");
  assert.match(
    verifyTail(input),
    /before\n    \.\.\.\n    after\n  stack: location\.ts:5/,
  );
});

test("verify retains the first failure name when its diagnostic is too large", () => {
  const input = [
    "not ok 1 - huge failure",
    "  ---",
    ...Array(300).fill("  detail: large"),
    "  ...",
    "not ok 2 - small failure",
    "  ---",
    "  error: small",
    "  ...",
    "# fail 2",
  ].join("\n");
  const result = verifyTail(input);
  assert.match(result, /^not ok 1 - huge failure/);
  assert.match(result, /failure block truncated/);
  assert.match(result, /\[… 1 more failure blocks cut\]/);
  assert.ok(result.includes("# fail 2"));
  assert.ok(result.split("\n").length <= 200);
  assert.ok(Buffer.byteLength(result) <= 16 * 1024);
});

test("verify identifies a single oversized failure as truncated", () => {
  const result = verifyTail(
    [
      "not ok 1 - huge failure",
      "  ---",
      ...Array(300).fill("  detail: large"),
      "  ...",
      "# fail 1",
    ].join("\n"),
  );
  assert.match(result, /failure block truncated/);
  assert.doesNotMatch(result, /more failure blocks cut/);
  assert.ok(result.endsWith("# fail 1"));
  assert.ok(result.split("\n").length <= 200);
});

test("verify fits a 198-line failure with a cut notice and final summary", () => {
  const input = [
    "not ok 1 - almost full",
    "  ---",
    ...Array(195).fill("  detail"),
    "  ...",
    "not ok 2 - omitted",
    "  ---",
    "  ...",
    "# fail 2",
  ].join("\n");
  const result = verifyTail(input);
  assert.match(result, /  \.\.\.\n\[… 1 more failure blocks cut\]\n# fail 2$/);
  assert.ok(result.split("\n").length <= 200);
});

test("verify respects the line limit when a full failure precedes summary footers", () => {
  const result = verifyTail(
    [
      "not ok 1 - almost full",
      "  ---",
      ...Array(195).fill("  detail"),
      "  ...",
      "# fail 1",
      "# skipped 0",
      "# duration_ms 42",
    ].join("\n"),
  );
  assert.match(result, /^not ok 1 - almost full/);
  assert.match(result, /# fail 1/);
  assert.ok(result.split("\n").length <= 200);
});

test("verify reserves the failure summary before other tail lines", () => {
  const input = [
    "not ok 1 - large",
    "  ---",
    ...Array(192).fill("  detail"),
    "  ...",
    "not ok 2 - omitted",
    lines(3000),
    "# fail 2",
    "# skipped 0",
    "# todo 0",
    "# duration_ms 42",
  ].join("\n");
  const result = verifyTail(input);
  assert.match(result, /# fail 2/);
  assert.ok(result.split("\n").length <= 200);
});

test("verify clips a long final line safely within the remaining byte budget", () => {
  const result = verifyTail(
    [
      "not ok 1 - failed",
      "  ---",
      "  error: boom",
      "  ...",
      "é".repeat(10000) + " END",
    ].join("\n"),
  );
  assert.ok(result.endsWith(" END"));
  assert.ok(!result.includes("�"));
  assert.ok(Buffer.byteLength(result) <= 16 * 1024);
});

test("verify retains the final stderr lines after the failure summary", () => {
  const input = [
    "not ok 1 - early failure",
    "  ---",
    "  error: boom",
    "  ...",
    lines(3000),
    "# fail 1",
    ...Array.from({ length: 500 }, (_, i) => `stderr ${i + 1}`),
    "npm ERR! FINAL LINE",
  ].join("\n");
  const result = verifyTail(input);
  assert.match(result, /not ok 1 - early failure/);
  assert.match(result, /# fail 1/);
  assert.ok(result.endsWith("npm ERR! FINAL LINE"));
  assert.match(result, /\[… \d+ earlier lines cut\]/);
  assert.ok(result.split("\n").length <= 200);
  assert.ok(Buffer.byteLength(result) <= 16 * 1024);
});

test("verify bounds an unclosed diagnostic before passing output and summary", () => {
  const result = verifyTail(
    [
      "not ok 1 - interrupted failure",
      "  ---",
      "  error: boom",
      "  at: example.ts:4:2",
      lines(3000),
      "# fail 1",
    ].join("\n"),
  );
  assert.match(
    result,
    /not ok 1 - interrupted failure[\s\S]*at: example\.ts:4:2/,
  );
  assert.ok(result.endsWith("# fail 1"));
  assert.doesNotMatch(result, /failure blocks cut/);
  assert.ok(result.split("\n").length <= 200);
});

test("logTails: 48 KB total, then names only", () => {
  const big = Array.from({ length: 150 }, (_, i) => `${i} ${"y".repeat(100)}`);
  const { checks, note } = logTails(
    ["a", "b", "c", "d", "e"].map((name) => ({
      name,
      link: `u/${name}`,
      log: big.join("\n"),
    })),
  );
  const total = checks.reduce((n, c) => n + Buffer.byteLength(c.tail ?? ""), 0);
  assert.ok(total <= 48 * 1024);
  assert.ok(checks[0]!.tail && !checks.at(-1)!.tail);
  assert.equal(checks.at(-1)!.link, "u/e");
  assert.match(note!, /^\[\d+ more failing checks: names only\]$/);
  assert.equal(logTails([{ name: "x", link: "l" }]).note, undefined);
});

test("fence is longer than any backtick run inside", () => {
  assert.equal(fence("plain"), "```\nplain\n```");
  assert.equal(fence("a ```` b ``"), "`````\na ```` b ``\n`````");
});

// Node 23 and later print the spec reporter by default, even to a pipe, so each test names its reporter.
function nodeTest(source: string, reporter: "tap" | "spec"): string {
  const dir = mkdtempSync(join(tmpdir(), "verify-node-test-"));
  try {
    writeFileSync(join(dir, "failure.cjs"), source);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(
      process.execPath,
      ["--test", `--test-reporter=${reporter}`, "failure.cjs"],
      { cwd: dir, encoding: "utf8", env },
    );
    assert.equal(run.status, 1, run.stderr);
    return run.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const tapLikeFailure = `require("node:test")("multiline failure", () => { throw new Error("before\\n# diagnostic marker\\nnot ok 90 - diagnostic text\\nafter"); });`;

test("verify preserves Node-generated multiline diagnostics with TAP-like text", () => {
  const result = verifyTail(
    `${nodeTest(tapLikeFailure, "tap")}\n${lines(3000)}\n# fail 1`,
  );
  assert.match(
    result,
    /# diagnostic marker[\s\S]*not ok 90 - diagnostic text[\s\S]*after[\s\S]*stack:/,
  );
  assert.doesNotMatch(result, /more failure blocks cut/);
});

test("verify keeps TAP-like text inside a spec reporter error in its failure", () => {
  const result = verifyTail(nodeTest(tapLikeFailure, "spec"));
  assert.match(
    result,
    /^test at failure\.cjs:1:\d+\n✖ multiline failure \([\d.]+ms\)\n  Error: before\n  # diagnostic marker\n  not ok 90 - diagnostic text\n  after\n {6}at /,
  );
  assert.equal(result.match(/not ok 90/g)?.length, 1);
  assert.doesNotMatch(result, /more failure blocks cut/);
});

test("verify keeps the first spec reporter failures, the fail count and how many were cut (issue 180)", () => {
  const stdout = nodeTest(
    `const test = require("node:test");
for (let i = 1; i <= 60; i++) test(\`failing \${i}\`, () => { throw new Error(\`boom \${i}\`); });
for (let i = 1; i <= 500; i++) test(\`passing \${i}\`, () => {});`,
    "spec",
  );
  const stderr = Array.from({ length: 50 }, (_, i) => `stderr ${i + 1}`);
  const result = verifyTail(`${stdout}${stderr.join("\n")}`);
  const cut = /^\[… (\d+) more failure blocks cut\]$/m.exec(result);
  assert.ok(cut, "says how many failures were cut");
  const kept = result.slice(0, cut.index);
  const names = [...kept.matchAll(/^✖ failing (\d+) /gm)].map((m) =>
    Number(m[1]),
  );
  assert.ok(names.length > 1);
  assert.deepEqual(
    names,
    Array.from({ length: names.length }, (_, i) => i + 1),
  );
  assert.equal(Number(cut[1]), 60 - names.length);
  assert.match(
    kept,
    /^test at failure\.cjs:2:\d+\n✖ failing 1 \([\d.]+ms\)\n  Error: boom 1\n/,
  );
  assert.match(result, /^ℹ fail 60$/m);
  assert.ok(result.endsWith("stderr 50"));
  assert.ok(result.split("\n").length <= 200);
  assert.ok(Buffer.byteLength(result) <= 16 * 1024);
});

test("verify preserves a UTF-8 safe final stderr suffix after a summary", () => {
  const result = verifyTail(
    `not ok 1 - failed\n# fail 1\n${"é".repeat(9000)} FINAL`,
  );
  assert.match(result, /# fail 1/);
  assert.ok(result.endsWith(" FINAL"));
  assert.ok(!result.includes("�"));
  assert.ok(Buffer.byteLength(result) <= 16 * 1024);
});

test("verify bounds an oversized summary and retains the failure name", () => {
  const result = verifyTail(
    `not ok 1 - failure name\n# fail ${"1".repeat(17000)}`,
  );
  assert.match(result, /^not ok 1 - failure name/);
  assert.ok(Buffer.byteLength(result) <= 16 * 1024);
});

test("verify retains a prefix of an oversized failure name", () => {
  const result = verifyTail(
    `not ok 1 - distinctive ${"é".repeat(9000)}\n  ---\n  error: boom\n  ...\n# fail 1`,
  );
  assert.match(result, /^not ok 1 - distinctive /);
  assert.match(result, /failure block truncated/);
  assert.match(result, /# fail 1/);
  assert.ok(!result.includes("�"));
  assert.ok(Buffer.byteLength(result) <= 16 * 1024);
});
