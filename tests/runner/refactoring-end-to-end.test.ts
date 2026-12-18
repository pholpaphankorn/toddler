import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "../runner-fixture.ts";
import { command } from "../../src/process.ts";
import { FilesTracker } from "../../src/tracker/files.ts";
import { NoneForge } from "../../src/forge/none.ts";
import {
  checkRefactoring,
  hotspots,
  refactoringDue,
} from "../../src/refactoring/index.ts";
import type { State } from "../../src/jobs.ts";
import type { Finding } from "../../src/findings/index.ts";
import { captureConsole } from "../capture-console.ts";

const finding = (title: string, over: Partial<Finding> = {}) => ({
  title,
  kind: "refactoring",
  severity: "low",
  fingerprint: {
    role: "refactoring",
    rule: "split",
    file: "src/big.ts",
    symbol: title,
  },
  steps: ["open src/big.ts"],
  expected: { path: "AGENTS.md", quote: "# A" },
  actual: "src/big.ts is too large",
  environment: { commit: "c", node: "n", git: "g", macos: "m" },
  evidence: "900 lines",
  acceptance: ["big.ts is split"],
  handsOn: false,
  adult: false,
  askBefore: "none",
  repro: "exit 1",
  ...over,
});

const job = (number: number) => ({
  number,
  branch: `b${number}`,
  baseBranch: "main",
  baseSha: "s",
  status: "landed" as const,
  reviewRounds: 0,
  mergeFixRounds: 0,
});

test("a review is due after 10 landed issues or 7 days, whichever first", () => {
  const day = 86_400_000;
  const now = Date.parse("2026-12-17T00:00:00Z");
  const state = (n: number, last?: number): State => ({
    repository: "r",
    jobs: Object.fromEntries(
      Array.from({ length: n }, (_, i) => [i + 1, job(i + 1)]),
    ),
    ...(last === undefined
      ? {}
      : { lastRefactoring: new Date(last).toISOString() }),
  });
  assert.equal(refactoringDue(state(9, now - day), now), undefined);
  assert.equal(refactoringDue(state(10, now - day), now)?.reason, "landed");
  assert.equal(refactoringDue(state(0, now - 7 * day), now)?.reason, "week");
  assert.equal(refactoringDue(state(0, now - 6 * day), now), undefined);
  assert.equal(refactoringDue(state(0), now)?.reason, "week");
  const counted = state(12, now - day);
  counted.refactoredLanded = [1, 2, 3, 4];
  assert.equal(refactoringDue(counted, now), undefined);
});

test("hotspots weigh how often and how much a file changes", () => {
  const log = [
    ...Array(8).fill("1\t1\tsrc/tiny-often.ts"),
    "400\t200\tsrc/big-once.ts",
    ...Array(5).fill("40\t20\tsrc/both.ts"),
    "3\t0\tsrc/gone.ts",
  ].join("\n");
  const spots = hotspots(log, (f) => (f.includes("gone") ? undefined : 100));
  assert.deepEqual(
    spots.map((s) => s.file),
    ["src/both.ts", "src/big-once.ts", "src/tiny-often.ts"],
  );
});

test("the gate keeps bounded refactorings, blockers first, and drops false links", () => {
  const a = finding("A first") as Finding;
  const b = finding("B second", { blockedBy: ["A first"] }) as Finding;
  const orphan = finding("C orphan", { blockedBy: ["Nowhere"] }) as Finding;
  const x = finding("X", { blockedBy: ["Y"] }) as Finding;
  const y = finding("Y", { blockedBy: ["X"] }) as Finding;
  const wrongKind = finding("D", { kind: "bug" }) as Finding;
  const huge = finding("E", {
    acceptance: ["1", "2", "3", "4", "5", "6"],
  }) as Finding;
  const { kept } = checkRefactoring([b, a, orphan, x, y, wrongKind, huge]);
  assert.deepEqual(
    kept.map((f) => f.title),
    ["A first", "B second"],
  );
});

function repo() {
  const root = mkdtempSync(join(tmpdir(), "refactoring-e2e-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  writeFileSync(join(root, "AGENTS.md"), "# A\n");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/big.ts"), "export {};\n");
  mkdirSync(join(root, ".sandcastle"));
  writeFileSync(join(root, ".sandcastle/config.json"), "{}");
  git("add", ".");
  git("commit", "-qm", "base");
  git("branch", "-M", "main");
  return { root, git };
}

test("through the runner, a refactoring session writes linked issues and leaves the checkout unchanged", async () => {
  const r = repo();
  const prompts: string[] = [];
  const found = [
    finding("Split the parser"),
    finding("Rename parser helpers", { blockedBy: ["Split the parser"] }),
  ];
  const cli = (model: string) => ({
    model,
    buildPrintCommand: () => ({ command: "cli", stdin: "" }),
  });
  const { runner } = fixture(
    { loops: ["refactoring"] },
    {
      root: r.root,
      git: () => command,
      tracker: new FilesTracker(r.root),
      forge: new NoneForge(r.root),
      sandcastle: {
        codex: cli,
        claudeCode: cli,
        createSandbox: async () => ({
          worktreePath: r.root,
          close: async () => ({}),
          exec: async (cmd: string) => ({
            exitCode: cmd.startsWith("umask") ? 0 : 1,
            stdout: "",
            stderr: "",
          }),
          run: async ({ prompt }: { prompt: string }) => {
            prompts.push(prompt);
            return {
              stdout: `<sandcastle-findings>${JSON.stringify({ findings: found })}</sandcastle-findings>`,
            };
          },
        }),
      },
    },
  );
  const before = r.git("status", "--porcelain");
  const head = r.git("rev-parse", "HEAD");
  const quietLog = captureConsole();
  const quietError = captureConsole("error");
  try {
    const tracked: Promise<void>[] = [];
    await runner.fillFinder("main", (p) => tracked.push(p));
    await Promise.all(tracked);
  } finally {
    quietLog.restore();
    quietError.restore();
  }
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /read-only finder|Never edit files/);
  assert.match(prompts[0]!, /Hotspots/);
  assert.equal(r.git("status", "--porcelain"), before, "working tree changed");
  // The host landed the issues on the base; the role itself changed no source.
  assert.deepEqual(
    r
      .git("diff", "--name-only", head, "main")
      .split("\n")
      .filter((p) => p && !p.startsWith(".sandcastle/specs/")),
    [],
  );
  // Only the host's own finding branches exist besides main.
  assert.deepEqual(
    r
      .git("for-each-ref", "refs/heads", "--format=%(refname:short)")
      .split("\n")
      .filter((b) => b !== "main" && !/^toddler\/finding-\d+$/.test(b)),
    [],
  );
  const files = r
    .git("ls-tree", "-r", "--name-only", "main", "--", ".sandcastle/specs")
    .split("\n");
  const first = files.find((p) => p.includes("split-the-parser"))!;
  const second = files.find((p) => p.includes("rename-parser"))!;
  assert.ok(first && second, files.join(","));
  const firstNumber = /issues\/(\d+)-/.exec(first)![1];
  const text = r.git("show", `main:${second}`);
  assert.match(text, new RegExp(`blocked_by: \\[${firstNumber}\\]`));
  assert.match(text, /found-by-refactoring/);
  assert.ok(runner.state.lastRefactoring);
  assert.equal(
    readFileSync(join(r.root, "src/big.ts"), "utf8"),
    "export {};\n",
  );
});
