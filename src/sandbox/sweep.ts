// Owns stripping sandcastle's signal listeners and the sandbox sweep; leaves the private-home agent, stopAgent and the stop signal to agent.ts.
import type { Sandbox } from "@ai-hero/sandcastle";
import { execFile } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { bwrapRootOf, isSandboxRoot } from "../sandbox.ts";
import { ownSignalListeners, stopSignals } from "./agent.ts";

const execFileAsync = promisify(execFile);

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
