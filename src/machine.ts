// Owns the machine-wide shared settings file and directory. Leaves per-repository config to other files.
import {
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { execFile } from "node:child_process";

// Process liveness: the start time of a pid, "" when it runs but its start time cannot be read, or undefined when no such process runs.
export type Pids = { startTime(pid: number): Promise<string | undefined> };

// Whether a recorded pid is still the process that recorded it: it runs, and its start time is the recorded one.
// When either start time is unknown a reused pid cannot be told apart, so the record is kept: a live holder is
// never cleared, at the cost of waiting on a reused pid until it ends.
export const sameProcess = (
  now: string | undefined,
  recorded: string | undefined,
) => now !== undefined && (!now || !recorded || now === recorded);

// Liveness alone, for when `ps` cannot start. EPERM means the pid runs but this process may not signal it.
function livenessAlone(pid: number): string | undefined {
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  try {
    process.kill(pid, 0);
    return "";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM" ? "" : undefined;
  }
}

// Start times read with `ps`, the program named. Only a `ps` that ran and exited says a pid is gone. One that could
// not start says nothing: macOS refuses to start the setuid `ps` inside any sandbox, which throws at once (EPERM),
// and a missing `ps` fails later (ENOENT). Those fall back to liveness alone.
export function processPids(ps = "ps"): Pids {
  return {
    startTime: (pid) =>
      new Promise((resolve) => {
        try {
          execFile(ps, ["-o", "lstart=", "-p", String(pid)], (error, out) => {
            if (error && typeof error.code !== "number")
              resolve(livenessAlone(pid));
            else resolve(error || !out.trim() ? undefined : out.trim());
          });
        } catch {
          resolve(livenessAlone(pid));
        }
      }),
  };
}

export const psPids: Pids = processPids();

// Limits shared by every run on this machine. They live in the machine settings file, never in a project's config.
export const machineDefaults = {
  // GitHub's hourly 5,000 per bucket, at 80 percent.
  forgeBudget: { rest: 4000, graphql: 4000 },
  sessionCap: 10,
  diskFloorGb: 10,
};
export type MachineSettings = typeof machineDefaults;
export const sharedLimits = Object.keys(machineDefaults);

// The per-user folder outside every project: $TODDLER_HOME, else $XDG_CONFIG_HOME/toddler, else ~/.config/toddler.
export function machineDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return (
    env.TODDLER_HOME ??
    join(env.XDG_CONFIG_HOME || join(home, ".config"), "toddler")
  );
}

export type LoginMode = "host" | "server";
export const loginModes: LoginMode[] = ["host", "server"];

// Where provider logins come from: TODDLER_LOGIN in the environment, else "login" in the machine settings file, else host. No other variable (CI included) changes it.
export function loginMode(
  env: NodeJS.ProcessEnv = process.env,
  dir = machineDir(env),
): LoginMode {
  let value: unknown = env.TODDLER_LOGIN;
  let from = "TODDLER_LOGIN";
  if (value === undefined || value === "") {
    value = undefined;
    try {
      const file = JSON.parse(readFileSync(settingsFile(dir), "utf8"));
      value = file.login ?? file.TODDLER_LOGIN;
      from = `login in ${settingsFile(dir)}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (value === undefined) return "host";
  if (!loginModes.includes(value as LoginMode))
    throw new Error(
      `${from} must be one of ${loginModes.join(", ")}, not ${JSON.stringify(value)}`,
    );
  return value as LoginMode;
}

export const settingsFile = (dir = machineDir()) => join(dir, "settings.json");

// The machine settings with defaults filled in; a missing file is just the defaults.
export function loadMachineSettings(dir = machineDir()): MachineSettings {
  let text: string;
  try {
    text = readFileSync(settingsFile(dir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return structuredClone(machineDefaults);
    throw error;
  }
  const file = JSON.parse(text);
  return {
    ...machineDefaults,
    ...file,
    forgeBudget: { ...machineDefaults.forgeBudget, ...file.forgeBudget },
  };
}

// Writes the defaults to the machine settings file when it is missing; an existing file is left as it is. Returns whether it wrote.
export function writeMachineDefaults(dir = machineDir()): boolean {
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(
      settingsFile(dir),
      `${JSON.stringify(machineDefaults, null, 2)}\n`,
      { flag: "wx" },
    );
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

export interface MachineIo {
  writeFile(path: string, data: string): void;
}

export interface MachineStoreOptions {
  dir?: string;
  pids?: Pids;
  pid?: number;
  io?: MachineIo;
  /** How long to wait for a live holder before giving up. */
  timeoutMs?: number;
}

// The shared folder: every read and write holds one machine-wide lock, and each file is written whole then renamed into place.
export class MachineStore {
  readonly dir: string;
  readonly pids: Pids;
  readonly pid: number;
  private io: MachineIo;
  private timeoutMs: number;

  constructor(o: MachineStoreOptions = {}) {
    this.dir = o.dir ?? machineDir();
    this.pids = o.pids ?? psPids;
    this.pid = o.pid ?? process.pid;
    this.io = o.io ?? {
      writeFile: (p, d) => writeFileSync(p, d, { mode: 0o600 }),
    };
    this.timeoutMs = o.timeoutMs ?? 30_000;
  }

  get lockPath() {
    return join(this.dir, "machine.lock");
  }

  // Runs fn while holding the machine lock. Runs in one process queue behind each other too.
  async withLock<T>(fn: () => T | Promise<T>): Promise<T> {
    mkdirSync(this.dir, { recursive: true });
    const deadline = Date.now() + this.timeoutMs;
    const mine = `${this.pid}\n${(await this.pids.startTime(this.pid)) ?? ""}\n${Math.random().toString(36).slice(2)}\n`;
    const staging = `${this.lockPath}.${this.pid}.${Math.random().toString(36).slice(2)}`;
    writeFileSync(staging, mine, { mode: 0o600 });
    try {
      for (;;) {
        try {
          // link is atomic and fails if the lock exists, so the lock never shows half written.
          linkSync(staging, this.lockPath);
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
        await this.clearIfStale();
        if (Date.now() > deadline)
          throw new Error(`Machine lock held too long (${this.lockPath})`);
        await sleep(5);
      }
    } finally {
      rmSync(staging, { force: true });
    }
    try {
      return await fn();
    } finally {
      // Only remove a lock that is still ours.
      try {
        if (readFileSync(this.lockPath, "utf8") === mine)
          rmSync(this.lockPath, { force: true });
      } catch {}
    }
  }

  // A lock whose pid is dead, or reused by a process with another start time, is cleared. A live holder is respected.
  private async clearIfStale() {
    let text: string;
    try {
      text = readFileSync(this.lockPath, "utf8");
    } catch {
      return;
    }
    const [first = "", started] = text.split("\n");
    const pid = Number(first);
    if (!Number.isInteger(pid) || pid <= 0) return;
    if (sameProcess(await this.pids.startTime(pid), started)) return;
    try {
      if (readFileSync(this.lockPath, "utf8") === text)
        rmSync(this.lockPath, { force: true });
    } catch {}
  }

  read<T>(name: string): Promise<T | undefined> {
    return this.withLock(() => this.readLocked<T>(name));
  }

  write(name: string, value: unknown): Promise<void> {
    return this.withLock(() => this.writeLocked(name, value));
  }

  // Read, change and write one file under a single hold of the lock.
  update<T>(name: string, change: (current: T | undefined) => T): Promise<T> {
    return this.withLock(() => {
      const next = change(this.readLocked<T>(name));
      this.writeLocked(name, next);
      return next;
    });
  }

  // Only inside withLock.
  readLocked<T>(name: string): T | undefined {
    try {
      return JSON.parse(readFileSync(join(this.dir, name), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  writeLocked(name: string, value: unknown) {
    const path = join(this.dir, name);
    const tmp = `${path}.tmp`;
    try {
      this.io.writeFile(tmp, JSON.stringify(value, null, 2) + "\n");
      renameSync(tmp, path);
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
  }
}
