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

export const readMacPressure = () =>
  new Promise<PressureLevel | undefined>((resolve) =>
    execFile(
      "sysctl",
      ["-n", "kern.memorystatus_vm_pressure_level"],
      (error, out) => {
        const level = error ? undefined : parsePressure(out);
        if (level === undefined)
          warnUnreadable(
            error ? error.message.trim() : `output "${out.trim()}"`,
          );
        resolve(level);
      },
    ),
  );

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
  const pairs = [
    ["memory.max", "memory.current"],
    ["memory/memory.limit_in_bytes", "memory/memory.usage_in_bytes"],
  ] as const;
  for (const [limitFile, usageFile] of pairs) {
    const limit = num(await m.cgroup(limitFile)); // v2 says "max" for no limit
    const usage = num(await m.cgroup(usageFile));
    // v1 reports an enormous number for no limit.
    if (limit === undefined || usage === undefined || limit >= 2 ** 60)
      continue;
    const left = Math.max(0, limit - usage);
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
