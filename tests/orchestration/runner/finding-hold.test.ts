import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, fillSlots } from "../../runner-fixture.ts";
import { command } from "../../../src/infrastructure/utils/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { NoneForge } from "../../../src/adapters/forge/none.ts";
import type { Finding } from "../../../src/domain/findings/index.ts";
import { captureConsole } from "../../capture-console.ts";

const finding = (title: string): Finding => ({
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
});

function repo() {
  const root = mkdtempSync(join(tmpdir(), "finding-hold-"));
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
  return root;
}

// Runs one refactoring session whose replay gate waits until released, and reports the run's state around the decision.
async function session(
  loops: string[],
  decide: (found: Finding[]) => Finding[],
) {
  const root = repo();
  const cli = (model: string) => ({
    model,
    buildPrintCommand: () => ({ command: "cli", stdin: "" }),
  });
  let sessions = 0;
  const { runner, stage, tracker } = fixture(
    { loops },
    {
      root,
      git: () => command,
      tracker: new FilesTracker(root),
      forge: new NoneForge(root),
      sandcastle: {
        codex: cli,
        claudeCode: cli,
        createSandbox: async () => ({
          worktreePath: root,
          close: async () => ({}),
          exec: async (cmd: string) => ({
            exitCode: cmd.startsWith("umask") ? 0 : 1,
            stdout: "",
            stderr: "",
          }),
          run: async () => {
            sessions++;
            return {
              stdout: `<sandcastle-findings>${JSON.stringify({ findings: [finding("Split the parser")] })}</sandcastle-findings>`,
            };
          },
        }),
      },
    },
  );
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let asked!: () => void;
  const reached = new Promise<void>((r) => (asked = r));
  stage.replay = async (found: Finding[]) => {
    asked();
    await gate;
    return decide(found);
  };
  const quietLog = captureConsole();
  const quietError = captureConsole("error");
  try {
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => tracked.push(p));
    if (loops.includes("refactoring")) await reached;
    const before = runner.activity.finding;
    release();
    await Promise.all(tracked);
    return {
      before,
      after: runner.activity.finding,
      issues: await tracker.issues(),
      sessions,
    };
  } finally {
    quietLog.restore();
    quietError.restore();
  }
}

test("the run stays online until the gate decides, then holds nothing", async () => {
  const kept = await session(["refactoring"], (found) => found);
  assert.equal(kept.before, true);
  assert.equal(kept.after, false);
  assert.equal(kept.issues.length, 1, "the written finding is a backlog issue");
});

test("a finding dropped at the gate stops holding the run", async () => {
  const dropped = await session(["refactoring"], () => []);
  assert.equal(dropped.before, true);
  assert.equal(dropped.after, false);
  assert.equal(dropped.issues.length, 0);
});

test("with only the implementation loop, no finder session or wait exists", async () => {
  const plain = await session(["implement-review"], (found) => found);
  assert.equal(plain.sessions, 0);
  assert.equal(plain.before, false);
});
