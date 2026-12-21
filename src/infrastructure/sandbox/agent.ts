// Owns the private-home agent, the stop signal and stopAgent; leaves the sandbox sweep and stripping sandcastle's signal listeners to sweep.ts.
import type { AgentProvider, Sandbox } from "@ai-hero/sandcastle";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { providerAdapters } from "../../adapters/providers/index.ts";
import { forgeTokenNames } from "../../adapters/forge/index.ts";

// Host-only variables, blanked in every sandbox environment (the sandbox
// provider's env) and unset again in the agent's shell: each provider's and each
// forge's, as their adapters state them. A function, since the adapters load
// after this file when they import the sandbox.
//
// Rule for every secret: it reaches a sandbox only through the setup command's
// stdin into a private 0600 file, never a command line, an environment export,
// a toddler flag, a git remote URL or `.git/config`.
export const hostOnlyVariables = (): string[] => [
  ...Object.values(providerAdapters).flatMap(
    (adapter) => adapter.hostVariables,
  ),
  ...forgeTokenNames(),
];
// Every key in the project's .sandcastle/.env, which Sandcastle copies into each sandbox.
export const envFileKeys = (root: string): string[] => {
  const file = join(root, ".sandcastle/.env");
  return existsSync(file)
    ? Object.keys(parseEnv(readFileSync(file, "utf8")))
    : [];
};

// The env toddler gives the sandbox provider: the host-only variables and every
// key in the project's env file, all blank.
export const blankedSandboxEnv = (root?: string) =>
  Object.fromEntries(
    [...hostOnlyVariables(), ...(root ? envFileKeys(root) : [])].map((name) => [
      name,
      "",
    ]),
  );

// Tokens of the agents this process started; stopAgent signals no other. A
// sandbox whose exec runs on the host, like a test's fake sandbox run by an
// agent inside its own sandbox, reads that agent's pid file from the shared
// TMPDIR, and signalling it would stop the agent that ran the test.
const startedTokens = new Set<string>();

// Sandcastle supplies HOME and TMPDIR for each private Seatbelt sandbox.
export function privateHomeAgent(
  baseAgent: AgentProvider,
  // Provider extras: variables to unset (space-separated) and shell to run first.
  extra: { clear?: string; env?: string } = {},
): AgentProvider {
  return {
    ...baseAgent,
    buildPrintCommand(options) {
      const print = baseAgent.buildPrintCommand(options);
      const clear = `unset ${hostOnlyVariables().join(" ")}${extra.clear ? ` ${extra.clear}` : ""}; `;
      const temp = extra.env ?? "";
      // stopAgent signals this shell's process group while the file exists.
      // The no-op trap keeps the shell alive until the agent has cleaned up,
      // and unlike an ignored signal it is not inherited by the agent.
      const pid = '"$TMPDIR/toddler-agent.pid"';
      // Under Bubblewrap $$ is a number in the sandbox's own PID namespace, so
      // the file also holds a token this shell's command line carries, which
      // lets stopAgent find the host's PID for it.
      const token = randomBytes(8).toString("hex");
      startedTokens.add(token);
      const shell = `trap : TERM INT; : toddler-${token}; echo "$$ ${token}" > ${pid}; ${clear}${temp}${print.command}; status=$?; rm -f ${pid}; exit $status`;
      return {
        ...print,
        command: `perl -MPOSIX -e 'POSIX::setsid() or die $!; exec "/bin/sh", "-c", $ARGV[0] or die $!' '${shell.replaceAll("'", "'\\''")}'`,
      };
    },
  };
}

// The host PID of the process a sandbox knows as `inside`. Bubblewrap gives each
// exec its own PID namespace, so the host's /proc/<pid>/status lists the
// sandbox's number last on its NSpid line; `matches` picks the one process of
// that number by its command line. Seatbelt shares the host's PIDs.
export function hostPid(
  inside: number,
  matches: (commandLine: string) => boolean,
): number | undefined {
  if (!Number.isInteger(inside) || inside < 1) return undefined;
  if (process.platform !== "linux") return inside;
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const nspid = /^NSpid:\s*(.+)$/m.exec(
        readFileSync(`/proc/${entry}/status`, "utf8"),
      )?.[1];
      if (nspid?.trim().split(/\s+/).at(-1) !== String(inside)) continue;
      if (matches(readFileSync(`/proc/${entry}/cmdline`, "utf8")))
        return Number(entry);
    } catch {}
  }
  return undefined;
}

// Sandcastle only SIGKILLs the agent's process group, but both CLIs start shell
// commands in groups of their own, which would outlive it. Claude kills them on
// SIGTERM; codex exec on SIGINT, its only handler (each adapter names its own). Seatbelt blocks signals from
// another sandbox-exec, so they come from the host.
export async function stopAgent(
  sandbox: Sandbox,
  stopSignal: NodeJS.Signals,
  graceMs = 10_000,
): Promise<void> {
  const read = await sandbox
    .exec('cat "$TMPDIR/toddler-agent.pid" 2>/dev/null')
    .catch(() => undefined);
  const [inside, token] = (read?.stdout.trim() ?? "").split(/\s+/);
  if (!token || !startedTokens.has(token)) return;
  const group = hostPid(Number(inside), (cmd) =>
    cmd.includes(`toddler-${token}`),
  );
  if (group === undefined || group <= 1) return;
  const signal = (name: NodeJS.Signals | 0) => {
    try {
      process.kill(-group, name);
      return true;
    } catch {
      return false;
    }
  };
  if (!signal(stopSignal)) return;
  for (const end = Date.now() + graceMs; Date.now() < end && signal(0);)
    await sleep(100);
  signal("SIGKILL");
}

export const ownSignalListeners = new Set<NodeJS.SignalsListener>();

// Toddler's SIGINT/SIGTERM listener; stripSignalListeners keeps only these.
// SIGHUP (the terminal closed) is a stop like the first Ctrl+C.
export const stopSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
export function onStopSignal(
  listener: NodeJS.SignalsListener,
  target: Pick<NodeJS.Process, "on" | "removeListener"> = process,
): () => void {
  ownSignalListeners.add(listener);
  for (const name of stopSignals) target.on(name, listener);
  return () => {
    ownSignalListeners.delete(listener);
    for (const name of stopSignals) target.removeListener(name, listener);
  };
}
