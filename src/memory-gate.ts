// Owns reading how short the machine is of memory and deciding whether a new session may start. Leaves the waiting itself to session-cap.ts.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { platform } from "node:os";

// What new sessions wait for, or undefined when they may start.
export type MemoryGate = () => Promise<string | undefined>;

export type PressureLevel = "normal" | "warning" | "critical";

// macOS reports kern.memorystatus_vm_pressure_level as 1 normal, 2 warning, 4 critical. Free bytes are not used: macOS counts memory it can reclaim as used.
export function parsePressure(out: string): PressureLevel | undefined {
  const n = Number(out.trim());
  return n === 1
    ? "normal"
    : n === 2
      ? "warning"
      : n === 4
        ? "critical"
        : undefined;
}

// A level that cannot be read does not hold anything back.
export function pressureGate(
  read: () => Promise<PressureLevel | undefined>,
): MemoryGate {
  return async () => {
    const level = await read();
    return level === "warning" || level === "critical"
      ? `memory pressure (${level}) to ease`
      : undefined;
  };
}

// Says once that the level cannot be read, so a gate that never holds is not silent.
export function warnOnce(log: (msg: string) => void = console.error) {
  let said = false;
  return (why: string) => {
    if (said) return;
    said = true;
    log(
      `toddler: cannot read memory pressure (${why}); new sessions will not be held for it`,
    );
  };
}

const warnUnreadable = warnOnce();

// `memory_pressure` runs where the sysctl is refused. Its "free percentage" is the kernel's own reclaim-aware figure (not vm_stat's free pages); at or below 10% is critical, at or below 20% warning.
export function parseFreePercentage(out: string): PressureLevel | undefined {
  const m = /memory free percentage:\s*(\d+)%/.exec(out);
  if (!m) return undefined;
  const pct = Number(m[1]);
  return pct <= 10 ? "critical" : pct <= 20 ? "warning" : "normal";
}

const run = (cmd: string, args: string[]) =>
  new Promise<{ out: string; error?: Error }>((resolve) =>
    execFile(cmd, args, (error, out) =>
      resolve({ out: String(out), error: error ?? undefined }),
    ),
  );

export async function readMacPressure(
  exec: typeof run = run,
): Promise<PressureLevel | undefined> {
  const sysctl = await exec("sysctl", [
    "-n",
    "kern.memorystatus_vm_pressure_level",
  ]);
  const level = sysctl.error ? undefined : parsePressure(sysctl.out);
  if (level) return level;
  const mp = await exec("memory_pressure", []);
  const fallback = mp.error ? undefined : parseFreePercentage(mp.out);
  if (!fallback)
    warnUnreadable(
      sysctl.error
        ? sysctl.error.message.trim()
        : `output "${sysctl.out.trim()}"`,
    );
  return fallback;
}

export const linuxFloorBytes = 1024 ** 3;

export interface LinuxMemory {
  /** Text of /proc/meminfo. */
  meminfo: () => Promise<string | undefined>;
  /** Text of a file under /sys/fs/cgroup; undefined when absent. */
  cgroup: (file: string) => Promise<string | undefined>;
}

const num = (s: string | undefined) => {
  const t = s?.trim();
  return t && Number.isFinite(Number(t)) ? Number(t) : undefined;
};

// Bytes available to new sessions: the kernel's MemAvailable, capped by what is left under a container's cgroup limit.
export async function linuxAvailable(
  m: LinuxMemory,
): Promise<number | undefined> {
  const kb = /^MemAvailable:\s+(\d+)\s*kB/m.exec(
    (await m.meminfo()) ?? "",
  )?.[1];
  let avail = kb === undefined ? undefined : Number(kb) * 1024;
  const sets = [
    ["memory.max", "memory.current", "memory.stat", "inactive_file"],
    [
      "memory/memory.limit_in_bytes",
      "memory/memory.usage_in_bytes",
      "memory/memory.stat",
      "total_inactive_file",
    ],
  ] as const;
  for (const [limitFile, usageFile, statFile, key] of sets) {
    const limit = num(await m.cgroup(limitFile)); // v2 says "max" for no limit
    const usage = num(await m.cgroup(usageFile));
    // v1 reports an enormous number for no limit.
    if (limit === undefined || usage === undefined || limit >= 2 ** 60)
      continue;
    // Usage counts file cache the kernel frees only when asked, so a held run would never clear it. Use the working set (as docker stats and Kubernetes do).
    const inactive = num(
      new RegExp(`^${key}\\s+(\\d+)`, "m").exec(
        (await m.cgroup(statFile)) ?? "",
      )?.[1],
    );
    const left = Math.max(0, limit - Math.max(0, usage - (inactive ?? 0)));
    avail = avail === undefined ? left : Math.min(avail, left);
    break;
  }
  return avail;
}

export function availableGate(
  read: () => Promise<number | undefined>,
  floorBytes = linuxFloorBytes,
): MemoryGate {
  return async () => {
    const avail = await read();
    return avail !== undefined && avail < floorBytes
      ? `available memory to rise above ${Math.round(floorBytes / 2 ** 20)} MB (now ${Math.round(avail / 2 ** 20)} MB)`
      : undefined;
  };
}

const orUndefined = (p: Promise<string>) => p.catch(() => undefined);

export function systemMemoryGate(os: string = platform()): MemoryGate {
  if (os === "darwin") return pressureGate(readMacPressure);
  if (os !== "linux") return async () => undefined;
  return availableGate(() =>
    linuxAvailable({
      meminfo: () => orUndefined(readFile("/proc/meminfo", "utf8")),
      cgroup: (f) => orUndefined(readFile(`/sys/fs/cgroup/${f}`, "utf8")),
    }),
  );
}
