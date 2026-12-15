import { spawn as nodeSpawn } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { mkdir, open, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Pids } from "./runner.ts";
import { onStopSignal } from "./sandbox/agent.ts";
import { endReason, summarize, type RunOutcome } from "./outcome.ts";
import { notifyTerminal } from "./terminal-notify.ts";

// Keep lines in memory while the disk is full, then append them when it recovers.
export class RunLog {
  path: string;
  private pending = "";
  constructor(path: string) {
    this.path = path;
  }
  line(text: string) {
    this.pending += `${new Date().toISOString()} ${text}\n`;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, this.pending);
      this.pending = "";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOSPC") throw error;
    }
  }
}

// The slice of `process` a session uses; tests pass an EventEmitter-backed stand-in.
export type Proc = Pick<
  NodeJS.Process,
  "on" | "removeListener" | "pid" | "exit" | "exitCode"
>;

export interface SessionOptions {
  runner: {
    interrupted: boolean;
    cancelDelivery?(): void;
    notifyAttention?: () => void;
    pids: Pids;
    sweep?(): Promise<void>;
    waitUntilReady(): Promise<boolean>;
    waitForLockDisk(): Promise<boolean>;
    recoverDisk(error: unknown): Promise<boolean>;
    retryDisk<T>(action: () => Promise<T>): Promise<T>;
    run(base: string, swept?: boolean): Promise<RunOutcome>;
  };
  quotas: { stop(): void };
  lockPath: string;
  log: RunLog;
  version: string;
  providers: string[];
  baseBranch: () => Promise<string>;
  // Runs once the lock is held, before the run starts.
  prepare?: () => Promise<void>;
  proc?: Proc;
  spawn?: typeof nodeSpawn;
  notify?: (signal: AbortSignal) => void | Promise<void>;
}

// Takes the lock. A lock whose pid is alive with the recorded start time refuses;
// a dead pid, or one reused by another process, is cleared as stale.
async function takeLock(path: string, pids: Pids, log: RunLog) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await open(path, "wx", 0o600);
    } catch (error) {
      if (attempt || (error as NodeJS.ErrnoException).code !== "EEXIST")
        throw error;
    }
    const [first = "", started] = readFileSync(path, "utf8").split("\n");
    const pid = Number(first);
    const now =
      Number.isInteger(pid) && pid > 0 ? await pids.startTime(pid) : "";
    if (now === "" || (now !== undefined && (!started || now === started)))
      throw new Error(
        `Runner lock held by run ${first.trim() || "unknown"} (.sandcastle/runner.lock)`,
      );
    rmSync(path, { force: true });
    log.line(`cleared stale lock left by run ${pid}`);
  }
}

// A previous run that left no "run ended:" line died silently: say so, with its last line.
function reportSilentDeath(log: RunLog) {
  const dir = dirname(log.path);
  let names: string[];
  try {
    names = readdirSync(dir).filter(
      (n) => /^run-.*\.log$/.test(n) && n !== basename(log.path),
    );
  } catch {
    return;
  }
  const last = names.sort().at(-1);
  if (!last) return;
  const lines = readFileSync(join(dir, last), "utf8")
    .split("\n")
    .filter(Boolean);
  if (lines.some((l) => / run ended: /.test(l))) return;
  const pid = lines.join("\n").match(/ pid (\d+) /)?.[1] ?? "unknown";
  const message = `previous run ${pid} ended without a final line (${last}); last line: ${lines.at(-1) ?? "(empty log)"}`;
  log.line(message);
  console.log(message);
}

// Everything around one run: lock, log, caffeinate, and the signals and crashes that end it.
export async function runSession(o: SessionOptions): Promise<RunOutcome> {
  const proc = o.proc ?? process;
  const { log } = o;
  let lock: Awaited<ReturnType<typeof takeLock>>;
  for (;;) {
    try {
      lock = await takeLock(o.lockPath, o.runner.pids, log);
      try {
        await lock.write(
          `${proc.pid}\n${(await o.runner.pids.startTime(proc.pid)) ?? ""}\n`,
          0,
          "utf8",
        );
      } catch (error) {
        await lock.close();
        await rm(o.lockPath, { force: true });
        throw error;
      }
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOSPC") throw error;
      if (!(await o.runner.waitForLockDisk())) throw error;
    }
  }
  reportSilentDeath(log);
  const notificationController = new AbortController();
  const notify =
    o.notify ??
    ((signal: AbortSignal) =>
      notifyTerminal(
        (message) => {
          try {
            log.line(message);
          } catch {}
        },
        { signal },
      ));
  const pending = new Set<Promise<void>>();
  const startNotification = () => {
    const task = Promise.resolve(notify(notificationController.signal));
    pending.add(task);
    void task.finally(() => pending.delete(task));
  };
  o.runner.notifyAttention = startNotification;
  let notified = false;
  const notifyEnd = async () => {
    if (!notified) {
      notified = true;
      startNotification();
    }
    await Promise.all(pending);
  };
  const caffeinate = (o.spawn ?? nodeSpawn)(
    "caffeinate",
    ["-is", "-w", String(proc.pid)],
    { stdio: "ignore" },
  );
  caffeinate.on("error", () => {}); // not macOS: nothing to keep awake
  // Also runs on `exit`, which a second Ctrl+C or a crash reaches without the finally below.
  const cleanup = () => {
    caffeinate.kill();
    rmSync(o.lockPath, { force: true });
  };
  proc.on("exit", cleanup);
  let reason: string | undefined;
  let stopping = false;
  let terminating = false;
  let forced = false;
  const stop = (signal: NodeJS.Signals) => {
    log.line(`signal received: ${signal}`);
    if (stopping) {
      if (signal === "SIGHUP") return;
      if (forced) return;
      forced = true;
      terminating = true;
      o.runner.cancelDelivery?.();
      let finished = false;
      const timer = setTimeout(() => {
        log.line("terminal notification: timed out during forced shutdown");
        notificationController.abort();
        finish();
      }, 500);
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        log.line("run ended: interrupted (forced)");
        cleanup();
        proc.exit(130);
      };
      void notifyEnd().then(finish);
      return;
    }
    stopping = true;
    if (signal === "SIGHUP") reason = "terminal closed";
    o.runner.interrupted = true;
    o.quotas.stop();
    proc.exitCode = 130;
  };
  const offStop = onStopSignal(stop, proc);
  const crash = (error: unknown) => {
    o.runner.interrupted = true;
    o.runner.cancelDelivery?.();
    o.quotas.stop();
    const err = error instanceof Error ? error : new Error(String(error));
    const outcome: RunOutcome = {
      stop: { kind: "crashed", error: err },
      sleptMs: 0,
      offlineMs: 0,
      quotaUnverified: [],
      rateLimitedMs: 0,
      landed: [],
      waiting: [],
      attention: [],
    };
    log.line(`crash: ${err.stack ?? err.message}`);
    if (terminating) return;
    terminating = true;
    console.error(err.stack ?? err.message);
    console.log(summarize(outcome).lines[0]);
    void notifyEnd().then(() => {
      if (forced) return;
      log.line(`run ended: ${endReason(outcome.stop)}`);
      cleanup();
      proc.exit(1);
    });
  };
  proc.on("uncaughtException", crash);
  proc.on("unhandledRejection", crash);
  try {
    await o.runner.retryDisk(() =>
      mkdir(dirname(log.path), { recursive: true }).then(() => {}),
    );
    await o.runner.sweep?.();
    const ready = await o.runner.waitUntilReady();
    const baseBranch = ready ? await o.runner.retryDisk(o.baseBranch) : "";
    log.line(
      `toddler ${o.version} pid ${proc.pid} providers ${o.providers.join(",")} base ${baseBranch}`,
    );
    if (ready && o.prepare) await o.runner.retryDisk(o.prepare);
    const outcome = await o.runner.run(baseBranch, true);
    const { lines, exitCode } = summarize(outcome);
    const ended =
      (outcome.stop.kind === "interrupted" ||
        outcome.stop.kind === "interrupted-while-sleeping") &&
      reason
        ? reason
        : endReason(outcome.stop);
    log.line(`stopped: ${ended}`);
    for (const line of lines) {
      console.log(line);
      log.line(line);
    }
    if (outcome.stop.kind === "host-error") {
      console.error(outcome.stop.error.message);
      proc.exitCode = 1;
    } else if (exitCode) proc.exitCode = exitCode;
    await notifyEnd();
    if (!terminating) log.line(`run ended: ${ended}`);
    return outcome;
  } catch (error) {
    await notifyEnd();
    if (!terminating) log.line(`run ended: ${(error as Error).message}`);
    throw error;
  } finally {
    await notifyEnd();
    o.runner.notifyAttention = undefined;
    offStop();
    proc.removeListener("uncaughtException", crash);
    proc.removeListener("unhandledRejection", crash);
    proc.removeListener("exit", cleanup);
    caffeinate.kill();
    await lock.close();
    await rm(o.lockPath, { force: true });
  }
}
