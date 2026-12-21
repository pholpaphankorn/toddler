import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider, Sandbox } from "@ai-hero/sandcastle";
import {
  privateHomeAgent,
  stopAgent,
} from "../../../src/infrastructure/sandbox/agent.ts";

const agentModule = new URL(
  "../../../src/infrastructure/sandbox/agent.ts",
  import.meta.url,
).href;

// Stands in for the agent CLI: writes `stopped` when a stop signal reaches it.
// `wait` lets the trap run as soon as the signal arrives.
const agentScript = `trap 'echo > "$TMPDIR/stopped"; exit 1' TERM INT
echo > "$TMPDIR/ready"
sleep 600 &
wait
`;
const inner = '/bin/sh "$TMPDIR/agent.sh"';

const wrapped = () =>
  privateHomeAgent({
    buildPrintCommand: () => ({ command: inner }),
  } as unknown as AgentProvider).buildPrintCommand({
    prompt: "",
    dangerouslySkipPermissions: true,
  }).command;

// The same wrapper, built by another process, as the toddler run that started
// the agent running this test builds it.
const wrappedElsewhere = () => {
  const built = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { privateHomeAgent } from ${JSON.stringify(agentModule)};
process.stdout.write(privateHomeAgent({ buildPrintCommand: () => ({ command: ${JSON.stringify(inner)} }) }).buildPrintCommand({ prompt: "" }).command);`,
    ],
    { encoding: "utf8" },
  );
  assert.equal(built.status, 0, built.stderr);
  return built.stdout;
};

// Starts the agent under its own private TMPDIR, as a sandbox does, and
// returns its process group once the wrapper has written the pid file.
async function start(
  command: string,
  temp: string,
): Promise<{ agent: ChildProcess; group: number }> {
  writeFileSync(join(temp, "agent.sh"), agentScript);
  const agent = spawn("/bin/sh", ["-c", command], {
    env: { ...process.env, TMPDIR: temp },
    stdio: "ignore",
  });
  const pidFile = join(temp, "toddler-agent.pid");
  for (;;) {
    const group = /^(\d+) \w+$/.exec(
      existsSync(pidFile) ? readFileSync(pidFile, "utf8").trim() : "",
    )?.[1];
    // Ready only once the agent's trap is installed, or a stop could kill it untrapped.
    if (group && existsSync(join(temp, "ready")))
      return { agent, group: Number(group) };
    if (agent.exitCode !== null) assert.fail("agent exited before starting");
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

// Issue 273's end-to-end test gave the runner a sandbox like this one: its exec
// runs on the host and so sees the TMPDIR of the agent that runs the test.
const hostSandbox = (temp: string) =>
  ({
    exec: async (command: string) => {
      const run = spawnSync("/bin/sh", ["-c", command], {
        env: { ...process.env, TMPDIR: temp },
        encoding: "utf8",
      });
      return {
        exitCode: run.status ?? 1,
        stdout: run.stdout,
        stderr: run.stderr,
      };
    },
  }) as unknown as Sandbox;

// Issue 273: its implementation agent ran a test whose runner stopped a finder
// session through such a sandbox, and stopAgent signalled the agent itself.
test(
  "stopAgent leaves running an agent another process started, though it reads that agent's pid file",
  { timeout: 30_000 },
  async () => {
    const foreignTemp = mkdtempSync(join(tmpdir(), "toddler-foreign-"));
    const ownTemp = mkdtempSync(join(tmpdir(), "toddler-own-"));
    const started: { agent: ChildProcess; group: number }[] = [];
    try {
      const foreign = await start(wrappedElsewhere(), foreignTemp);
      started.push(foreign);
      await stopAgent(hostSandbox(foreignTemp), "SIGTERM", 5_000);
      assert.equal(existsSync(join(foreignTemp, "stopped")), false);
      assert.equal(foreign.agent.exitCode, null);

      // The same sandbox still stops an agent this process started.
      const own = await start(wrapped(), ownTemp);
      started.push(own);
      const exited = once(own.agent, "exit");
      await stopAgent(hostSandbox(ownTemp), "SIGTERM", 5_000);
      await exited;
      assert.equal(existsSync(join(ownTemp, "stopped")), true);
    } finally {
      for (const { agent, group } of started)
        if (agent.exitCode === null && agent.signalCode === null) {
          const exited = once(agent, "exit");
          process.kill(-group, "SIGKILL");
          await exited;
        }
      rmSync(foreignTemp, { recursive: true, force: true });
      rmSync(ownTemp, { recursive: true, force: true });
    }
  },
);
