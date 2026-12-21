import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSandbox,
  type AgentProvider,
  type Sandbox,
} from "@ai-hero/sandcastle";
import { nativeSandbox } from "../../native-sandbox.ts";
import {
  hostPid,
  onStopSignal,
  privateHomeAgent,
  stopAgent,
} from "../../../src/infrastructure/sandbox/agent.ts";
import {
  stripSignalListeners,
  sweepSandbox,
} from "../../../src/infrastructure/sandbox/sweep.ts";
import { sandboxSkip as skip } from "../../native-sandbox.ts";

const running = (pattern: string) => {
  try {
    return execFileSync("pgrep", ["-f", pattern], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
};

const fake = (command: string) =>
  ({ buildPrintCommand: () => ({ command }) }) as unknown as AgentProvider;

// Starts `command` as a fake agent in a real sandbox (Seatbelt or Bubblewrap), waits for
// a readiness line with the child PID, runs `check`, and cleans up whatever is left.
async function withAgent(
  extra: { clear?: string },
  command: (seconds: number) => string,
  signal: AbortSignal,
  check: (
    sandbox: Sandbox,
    child: number,
    seconds: number,
    root: string,
    // Settles once the agent's sandbox command has ended.
    ended: Promise<unknown>,
  ) => Promise<void>,
) {
  const seconds = 600 + Math.floor(Math.random() * 300);
  const root = mkdtempSync(join(tmpdir(), "toddler-stop-"));
  let sandbox: Sandbox | undefined;
  let agent: Promise<unknown> | undefined;
  let child: number | undefined;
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
      sandbox: await nativeSandbox(),
    });
    let ready!: (pid: number) => void;
    let failed!: (error: Error) => void;
    const readiness = new Promise<number>((resolve, reject) => {
      ready = resolve;
      failed = reject;
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
    });
    agent = sandbox
      .exec(
        privateHomeAgent(fake(command(seconds)), extra).buildPrintCommand({
          prompt: "",
          dangerouslySkipPermissions: true,
        }).command,
        {
          onLine: (line) => {
            const match = /^READY (\d+)$/.exec(line.trim());
            if (match) ready(Number(match[1]));
          },
        },
      )
      .then(
        (result) => {
          failed(
            new Error(
              `fake agent exited before readiness: ${JSON.stringify(result)}`,
            ),
          );
        },
        (error) => {
          failed(
            new Error(`fake agent failed before readiness: ${String(error)}`),
          );
        },
      );
    // READY names the sleep by its number inside the sandbox; Bubblewrap's PID
    // namespace makes that differ from the host's. READY can come before the
    // child execs, while its command line is still bash's, which holds
    // `sleep <seconds>` with a space; its PID is the same after the exec.
    // During the exec itself the command line reads empty for a moment, so
    // look again until it matches.
    const inside = await readiness;
    const isChild = (cmd: string) =>
      new RegExp(`sleep[\\0 ]${seconds}(\\D|$)`).test(cmd);
    while (!(child = hostPid(inside, isChild))) {
      if (signal.aborted)
        assert.fail(`no host process for sandbox pid ${inside}`);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    await check(sandbox, child, seconds, root, agent);
  } finally {
    try {
      try {
        if (child) {
          try {
            process.kill(child, "SIGKILL");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          }
        }
        if (sandbox) {
          await stopAgent(sandbox, "SIGKILL", 0);
          await sweepSandbox(sandbox, 1);
        }
      } finally {
        if (sandbox) await sandbox.close();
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
          `bash -c 'set -m; sleep ${seconds} & child=$!; trap "kill -9 -- -$child; exit 1" ${handled}; echo READY $child; wait'`,
        t.signal,
        async (sandbox, child) => {
          await stopAgent(sandbox, signal);
          await sweepSandbox(sandbox, 1);
          assert.equal(alive(child), false);
        },
      ),
  );
}

// macOS has no setsid(1); perl's POSIX::setsid does the same.
const selfDetached = (seconds: number) =>
  `bash -c 'trap "" INT TERM; perl -MPOSIX -e "setsid; exec @ARGV" nohup sleep ${seconds} >/dev/null 2>&1 & child=$!; trap "exit 1" INT; echo READY $child; wait'`;

test(
  "the sweep kills a self-detached command that ignores INT and TERM",
  {
    timeout: 30_000,
    skip:
      process.platform === "darwin"
        ? skip
        : "under Bubblewrap the sandbox's PID namespace ends a self-detached command with the agent",
  },
  (t) =>
    withAgent({}, selfDetached, t.signal, async (sandbox, child) => {
      await stopAgent(sandbox, "SIGINT", 2_000);
      assert.ok(alive(child), "detached sleep died early");
      const killed = await sweepSandbox(sandbox, 1);
      assert.ok(killed.length > 0);
      while (alive(child)) {
        t.signal.throwIfAborted();
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      assert.equal(alive(child), false);
    }),
);

test(
  "under Bubblewrap a self-detached command that ignores INT and TERM ends with the agent",
  {
    timeout: 30_000,
    skip:
      process.platform === "darwin"
        ? "Seatbelt shares the host's PIDs, so the sweep ends a self-detached command"
        : skip,
  },
  (t) =>
    withAgent(
      {},
      selfDetached,
      t.signal,
      async (sandbox, child, _seconds, _root, ended) => {
        await stopAgent(sandbox, "SIGINT", 2_000);
        // The race rejects at the test's timeout, so cleanup still runs when
        // the agent never ends.
        await Promise.race([
          ended,
          once(t.signal, "abort").then(() => t.signal.throwIfAborted()),
        ]);
        assert.equal(alive(child), false, "detached sleep outlived the agent");
        assert.deepEqual(await sweepSandbox(sandbox, 1), []);
      },
    ),
);

test(
  "stopAgent kills an agent that ignores its signal past the grace period, and the sweep spares host processes",
  { timeout: 30_000, skip },
  (t) =>
    withAgent(
      {},
      (seconds) =>
        `bash -c 'trap "" INT TERM; sleep ${seconds} & child=$!; echo READY $child; wait'`,
      t.signal,
      async (sandbox, child, seconds, root, ended) => {
        const host = spawn("sleep", [String(seconds + 1)], {
          cwd: root,
          stdio: "ignore",
        });
        try {
          await stopAgent(sandbox, "SIGTERM", 300);
          // Once the grace period ends, stopAgent SIGKILLs the agent's process
          // group (issue 177), and the sleep is in that group. Both end before
          // the sweep runs, so stopAgent alone ended them. A killed sleep
          // still answers signal 0 until it is reaped, hence the wait. The
          // race rejects at the test's timeout, so cleanup still runs when
          // the agent never ends.
          await Promise.race([
            ended,
            once(t.signal, "abort").then(() => t.signal.throwIfAborted()),
          ]);
          while (alive(child)) {
            t.signal.throwIfAborted();
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          const killed = await sweepSandbox(sandbox, 1);
          assert.ok(!killed.includes(host.pid!));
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
        sandbox: await nativeSandbox(),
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
