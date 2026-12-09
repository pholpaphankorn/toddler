import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSandbox,
  type AgentProvider,
  type Sandbox,
} from "@ai-hero/sandcastle";
import { seatbelt } from "@ai-hero/sandcastle/sandboxes/seatbelt";
import {
  onStopSignal,
  privateHomeAgent,
  stopAgent,
  stripSignalListeners,
  sweepSandbox,
} from "../src/agents.ts";

const running = (pattern: string) => {
  try {
    return execFileSync("pgrep", ["-f", pattern], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};

// Toddler's verify runs inside Seatbelt, and macOS refuses to nest it, so
// these tests skip there and run only when `npm test` runs on the host.
const skip = (() => {
  try {
    seatbelt();
    return false;
  } catch (error) {
    if ((error as { _tag?: string })._tag !== "NativeSandboxUnavailableError")
      throw error;
    return (error as Error).message;
  }
})();

const fake = (command: string) =>
  ({ buildPrintCommand: () => ({ command }) }) as unknown as AgentProvider;

// Starts `command` as a fake agent in a real seatbelt sandbox, waits for
// `sleep <seconds>` to appear, runs `check`, and cleans up whatever is left.
async function withAgent(
  extra: { clear?: string },
  command: (seconds: number) => string,
  signal: AbortSignal,
  check: (sandbox: Sandbox, seconds: number, root: string) => Promise<void>,
) {
  const seconds = 600 + Math.floor(Math.random() * 300);
  const root = mkdtempSync(join(tmpdir(), "toddler-stop-"));
  let sandbox: Sandbox | undefined;
  let agent: Promise<unknown> | undefined;
  try {
    execFileSync("git", ["init", "-q", "-b", "main", root]);
    writeFileSync(join(root, "f"), "f\n");
    execFileSync("git", ["-C", root, "add", "f"]);
    execFileSync("git", [
      "-C",
      root,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-qm",
      "f",
    ]);
    sandbox = await createSandbox({
      cwd: root,
      branch: "stop",
      sandbox: seatbelt(),
    });
    let exited: Error | undefined;
    agent = sandbox
      .exec(
        privateHomeAgent(fake(command(seconds)), extra).buildPrintCommand({
          prompt: "",
          dangerouslySkipPermissions: true,
        }).command,
      )
      .then(
        (result) => {
          exited = new Error(
            `fake agent exited before readiness: ${JSON.stringify(result)}`,
          );
        },
        (error) => {
          exited = new Error(
            `fake agent failed before readiness: ${String(error)}`,
          );
        },
      );
    while (!running(`sleep ${seconds}`)) {
      signal.throwIfAborted();
      if (exited) throw exited;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    await check(sandbox, seconds, root);
  } finally {
    try {
      if (running(`sleep ${seconds}`))
        execFileSync("pkill", ["-9", "-f", `sleep ${seconds}`]);
      if (sandbox) {
        await stopAgent(sandbox, "SIGKILL", 0);
        await sweepSandbox(sandbox, 1);
        await sandbox.close();
      }
      await agent;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}

// Like the real CLIs, the fake starts its tool command in a new process group
// and cleans it up only on the signal that provider handles.
for (const [provider, handled, signal, extra] of [
  ["claude", "TERM", "SIGTERM", {}],
  ["codex", "INT", "SIGINT", { clear: "CLAUDE_CODE_OAUTH_TOKEN" }],
] as const) {
  test(
    `cancel leaves no ${provider} shell command running`,
    { timeout: 30_000, skip },
    (t) =>
      withAgent(
        extra,
        (seconds) =>
          `bash -c 'set -m; sleep ${seconds} & child=$!; trap "kill -9 -- -$child; exit 1" ${handled}; wait'`,
        t.signal,
        async (sandbox, seconds) => {
          await stopAgent(sandbox, signal);
          await sweepSandbox(sandbox, 1);
          assert.equal(running(`sleep ${seconds}`), "");
        },
      ),
  );
}

test(
  "the sweep kills a self-detached command that ignores INT and TERM",
  { timeout: 30_000, skip },
  (t) =>
    withAgent(
      {},
      // macOS has no setsid(1); perl's POSIX::setsid does the same.
      (seconds) =>
        `bash -c 'trap "" INT TERM; perl -MPOSIX -e "setsid; exec @ARGV" nohup sleep ${seconds} >/dev/null 2>&1 & trap "exit 1" INT; wait'`,
      t.signal,
      async (sandbox, seconds) => {
        await stopAgent(sandbox, "SIGINT", 2_000);
        assert.ok(running(`sleep ${seconds}`), "detached sleep died early");
        const killed = await sweepSandbox(sandbox, 1);
        assert.ok(killed.length > 0);
        while (running(`sleep ${seconds}`)) {
          t.signal.throwIfAborted();
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        assert.equal(running(`sleep ${seconds}`), "");
      },
    ),
);

test(
  "the sweep kills an agent that ignores its signal past the grace period and spares host processes",
  { timeout: 30_000, skip },
  (t) =>
    withAgent(
      {},
      (seconds) => `bash -c 'trap "" INT TERM; sleep ${seconds}'`,
      t.signal,
      async (sandbox, seconds, root) => {
        const host = spawn("sleep", [String(seconds + 1)], {
          cwd: root,
          stdio: "ignore",
        });
        try {
          await stopAgent(sandbox, "SIGTERM", 300);
          assert.ok(running(`sleep ${seconds}$`), "agent stopped on its own");
          const killed = await sweepSandbox(sandbox, 1);
          assert.ok(!killed.includes(host.pid!));
          while (running(`sleep ${seconds}$`)) {
            t.signal.throwIfAborted();
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          assert.equal(running(`sleep ${seconds}$`), "");
          assert.ok(running(`sleep ${seconds + 1}`), "host sleep was killed");
        } finally {
          host.kill("SIGKILL");
        }
      },
    ),
);

test(
  "after createSandbox only toddler's signal listener remains",
  { timeout: 30_000, skip },
  async () => {
    const own = () => {};
    const off = onStopSignal(own);
    const root = mkdtempSync(join(tmpdir(), "toddler-signals-"));
    try {
      execFileSync("git", ["init", "-q", "-b", "main", root]);
      execFileSync("git", [
        "-C",
        root,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.invalid",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "f",
      ]);
      const sandbox = await createSandbox({
        cwd: root,
        branch: "signals",
        sandbox: seatbelt(),
      });
      try {
        assert.ok(process.listeners("SIGINT").length > 1);
        stripSignalListeners();
        assert.deepEqual(process.listeners("SIGINT"), [own]);
        assert.deepEqual(process.listeners("SIGTERM"), [own]);
      } finally {
        await sandbox.close();
      }
    } finally {
      off();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
