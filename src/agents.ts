import type { AgentProvider, Sandbox } from "@ai-hero/sandcastle";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { bwrapRootOf, isSandboxRoot } from "./sandbox.ts";

const execFileAsync = promisify(execFile);

// Host-only variables, blanked in every sandbox environment (the sandbox
// provider's env) and unset again in the agent's shell.
//
// Rule for every secret: it reaches a sandbox only through the setup command's
// stdin into a private 0600 file, never a command line, an environment export,
// a toddler flag, a git remote URL or `.git/config`.
export const hostOnlyVariables = [
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "ANTHROPIC_API_KEY",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GITLAB_TOKEN",
  "CODEX_USAGE_COMMAND",
  "CLAUDE_USAGE_COMMAND",
  "CLAUDE_USAGE_TOKEN_COMMAND",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN_FILE",
];
// The env toddler gives the sandbox provider.
export const blankedSandboxEnv = () =>
  Object.fromEntries(hostOnlyVariables.map((name) => [name, ""]));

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
      const clear = `unset ${hostOnlyVariables.join(" ")}${extra.clear ? ` ${extra.clear}` : ""}; `;
      const temp = extra.env ?? "";
      // stopAgent signals this shell's process group while the file exists.
      // The no-op trap keeps the shell alive until the agent has cleaned up,
      // and unlike an ignored signal it is not inherited by the agent.
      const pid = '"$TMPDIR/toddler-agent.pid"';
      // Under Bubblewrap $$ is a number in the sandbox's own PID namespace, so
      // the file also holds a token this shell's command line carries, which
      // lets stopAgent find the host's PID for it.
      const token = randomBytes(8).toString("hex");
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
  const group = hostPid(
    Number(inside),
    (cmd) => !!token && cmd.includes(`toddler-${token}`),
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

const ownSignalListeners = new Set<NodeJS.SignalsListener>();

// Toddler's SIGINT/SIGTERM listener; stripSignalListeners keeps only these.
// SIGHUP (the terminal closed) is a stop like the first Ctrl+C.
const stopSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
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

// Call right after every createSandbox: sandcastle's listeners SIGKILL and
// process.exit(1) before a stage's finally can stop its agent. Node copies the
// listener list before calling it, so removing them inside toddler's handler
// would be too late.
// shortcut: relies on sandcastle's internal listener behaviour (a flag that keeps them gone until every teardown unregisters); switch to an upstream option if sandcastle adds one.
export function stripSignalListeners(): void {
  if (!ownSignalListeners.size) return;
  for (const name of stopSignals)
    for (const listener of process.listeners(name))
      if (!ownSignalListeners.has(listener))
        process.removeListener(name, listener);
}

// SIGKILLs this user's processes, other than toddler, whose cwd is under the
// sandbox's worktree or its seatbelt private root. Run before close().
// shortcut: a process that moved its cwd outside those paths escapes.
export async function sweepSandbox(
  sandbox: Sandbox,
  issue: number,
): Promise<number[]> {
  const roots = [await realpath(sandbox.worktreePath).catch(() => "")];
  const tmp = await sandbox
    .exec('printf %s "$TMPDIR"')
    .then(({ stdout }) => stdout.trim().replace(/\/+$/, ""))
    .catch(() => "");
  if (isSandboxRoot(basename(dirname(tmp)))) roots.push(dirname(tmp));
  const bwrapRoot = bwrapRootOf(sandbox.worktreePath);
  if (bwrapRoot) {
    const real = await realpath(bwrapRoot).catch(() => bwrapRoot);
    roots.push(real, join(real, "home"), join(real, "tmp"));
  }
  const victims =
    process.platform === "linux"
      ? procCwdUnder(roots)
      : await lsofCwdUnder(roots);
  const killed: number[] = [];
  for (const pid of victims) {
    try {
      process.kill(pid, "SIGKILL");
      killed.push(pid);
    } catch {}
  }
  if (killed.length)
    console.log(
      `[issue #${issue}] killed ${killed.length} leftover process${killed.length === 1 ? "" : "es"} (pids ${killed.join(", ")})`,
    );
  return killed;
}

// Linux: a sandboxed process sees its own mount namespace, so its cwd /tmp is
// the host's <private root>/tmp. The path it shows would not match, so compare
// the directory itself (device and inode) by walking up from /proc/<pid>/cwd,
// which follows into the process's namespace.
export function procCwdUnder(roots: string[]): number[] {
  const wanted = new Set<string>();
  for (const root of roots) {
    if (root === "") continue;
    try {
      const { dev, ino } = statSync(root);
      wanted.add(`${dev}:${ino}`);
    } catch {}
  }
  const uid = process.getuid!();
  const found: number[] = [];
  for (const entry of readdirSync("/proc")) {
    const pid = Number(entry);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    try {
      if (statSync(`/proc/${entry}`).uid !== uid) continue;
      let path = `/proc/${entry}/cwd`;
      let last = "";
      for (let depth = 0; depth < 128; depth++) {
        const { dev, ino } = statSync(path);
        const id = `${dev}:${ino}`;
        if (wanted.has(id)) {
          found.push(pid);
          break;
        }
        if (id === last) break;
        last = id;
        path += "/..";
      }
    } catch {}
  }
  return found;
}

async function lsofCwdUnder(roots: string[]): Promise<number[]> {
  const listing = await execFileAsync(
    "lsof",
    ["-w", "-a", "-d", "cwd", "-u", String(process.getuid!()), "-Fn"],
    { maxBuffer: 16 * 1024 * 1024 },
  ).then(
    ({ stdout }) => stdout,
    // lsof exits 1 when some entries could not be read; keep what it found.
    (error: { stdout?: string }) => error.stdout ?? "",
  );
  const found: number[] = [];
  let pid = 0;
  for (const line of listing.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (
      line.startsWith("n") &&
      pid !== process.pid &&
      roots.some(
        (root) =>
          root !== "" &&
          (line.slice(1) === root || line.startsWith(`n${root}/`)),
      )
    )
      found.push(pid);
  }
  return found;
}
