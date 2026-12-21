import { test } from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Finding } from "../../../src/domain/findings/index.ts";
import { replayFindings } from "../../../src/orchestration/stage/replay.ts";
import type { State } from "../../../src/domain/jobs/index.ts";
import type { SandboxHost } from "../../../src/orchestration/stage/sandbox.ts";
import { command } from "../../../src/infrastructure/utils/index.ts";

const finding = (title: string, repro?: string) =>
  ({ title, repro }) as unknown as Finding;

// A real fixture repository; the fake sandcastle makes real worktrees and runs the command in them.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "replay-"));
  const g = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" });
  g("init", "-q", "-b", "main");
  g(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "base",
  );
  const sessions: string[] = [];
  const sandcastle = {
    createSandbox: async ({
      branch,
      baseBranch,
    }: {
      branch: string;
      baseBranch: string;
    }) => {
      const path = join(root, ".wt", branch.replaceAll("/", "-"));
      g("worktree", "add", "-q", "-b", branch, path, baseBranch);
      return {
        worktreePath: path,
        close: async () => ({ preservedWorktreePath: path }),
        exec: async (cmd: string) => {
          try {
            execFileSync("/bin/sh", ["-c", cmd], { cwd: path, stdio: "pipe" });
            return { exitCode: 0, stdout: "", stderr: "" };
          } catch (error) {
            return {
              exitCode: (error as { status: number }).status,
              stdout: "",
              stderr: "",
            };
          }
        },
        run: async () => {
          sessions.push("agent");
          return { stdout: "" };
        },
      };
    },
  };
  const host = {
    config: { commandTimeoutMinutes: 5 },
    root,
    gitCommand: command,
    clock: { now: () => 1, wait: () => new Promise<void>(() => {}) },
    sandcastle,
    sandboxProvider: {},
    sweep: async () => [],
  } as unknown as SandboxHost;
  return { root, host, sessions };
}
const state = (): State => ({ repository: "r", jobs: {} });
const signal = new AbortController().signal;

test("a repro that fails on both replays is kept; a passing one is dropped as flaky; none is dropped and counted", async () => {
  const { root, host, sessions } = fixture();
  try {
    const s = state();
    const kept = await replayFindings(
      host,
      [finding("fails", "exit 1"), finding("passes", "true"), finding("none")],
      s,
      "main",
      signal,
    );
    assert.deepEqual(
      kept.map((f) => f.title),
      ["fails"],
    );
    assert.equal(s.droppedFlaky, 1);
    assert.equal(s.droppedNoRepro, 1);
    assert.deepEqual(sessions, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a repro that passes on the second replay is dropped as flaky and writes nothing", async () => {
  const { root, host } = fixture();
  try {
    const s = state();
    // Fails the first time (marker absent in /tmp), passes the second.
    const marker = join(root, "marker");
    const kept = await replayFindings(
      host,
      [
        finding(
          "flaky",
          `[ ! -e '${marker}' ] && { touch '${marker}'; exit 1; }; exit 0`,
        ),
      ],
      s,
      "main",
      signal,
    );
    assert.deepEqual(kept, []);
    assert.equal(s.droppedFlaky, 1);
    assert.ok(existsSync(marker));
    assert.equal(readFileSync(marker, "utf8"), "");
    // Only the base branch remains: each replay's sandbox was discarded.
    assert.equal(
      execFileSync("git", ["branch", "--list"], { cwd: root })
        .toString()
        .trim(),
      "* main",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
