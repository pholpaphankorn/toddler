// Owns one run's session: lock, log, caffeinate, signals and crashes; leaves the lock and log files to run-lock.ts and run-log.ts, and the run loop to the runner.
import { spawn as nodeSpawn } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { onStopSignal } from "../../infrastructure/sandbox/index.ts";
import {
  endReason,
  summarize,
  type RunOutcome,
} from "../../domain/outcome/index.ts";
import { notifyTerminal } from "../../adapters/terminal/index.ts";
import { psPids, type Pids } from "../../infrastructure/utils/index.ts";
import { reportSilentDeath, type RunLog } from "./run-log.ts";
import { takeLock } from "./run-lock.ts";
import type { Run } from "../runner/index.ts";

// The slice of `process` a session uses; tests pass an EventEmitter-backed stand-in.
export type Proc = Pick<
  NodeJS.Process,
  "on" | "removeListener" | "pid" | "exit" | "exitCode"
>;

export interface SessionOptions {
  // What a session uses of the run it holds.
  runner: Pick<Run, "run"> & {
    control: Pick<Run["control"], "stop" | "forceStop">;
    workspace: Pick<
      Run["workspace"],
      "ready" | "waitForLockDisk" | "retry" | "sweep"
    >;
    issues: Pick<Run["issues"], "onAttention">;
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
  // Tells whether the process an earlier lock names is still alive.
  pids?: Pids;
  spawn?: typeof nodeSpawn;
  notify?: (signal: AbortSignal) => void | Promise<void>;
}

// Everything around one run: lock, log, caffeinate, and the signals and crashes that end it.
export async function runSession(o: SessionOptions): Promise<RunOutcome> {
  const { log, proc = process, pids = psPids } = o;
  const { control, workspace } = o.runner;
  let lock: Awaited<ReturnType<typeof takeLock>>;
  for (;;) {
    try {
      lock = await takeLock(o.lockPath, pids, log);
      try {
        await lock.write(
          `${proc.pid}\n${(await pids.startTime(proc.pid)) ?? ""}\n`,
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
      if (!(await workspace.waitForLockDisk())) throw error;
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
  o.runner.issues.onAttention = startNotification;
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
      control.forceStop();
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
    control.stop();
    o.quotas.stop();
    proc.exitCode = 130;
  };
  const offStop = onStopSignal(stop, proc);
  const crash = (error: unknown) => {
    control.stop();
    control.forceStop();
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
    await workspace.retry(() =>
      mkdir(dirname(log.path), { recursive: true }).then(() => {}),
    );
    await workspace.sweep();
    const ready = await workspace.ready();
    const baseBranch = ready ? await workspace.retry(o.baseBranch) : "";
    log.line(
      `toddler ${o.version} pid ${proc.pid} providers ${o.providers.join(",")} base ${baseBranch}`,
    );
    if (ready && o.prepare) await workspace.retry(o.prepare);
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
    o.runner.issues.onAttention = undefined;
    offStop();
    proc.removeListener("uncaughtException", crash);
    proc.removeListener("unhandledRejection", crash);
    proc.removeListener("exit", cleanup);
    caffeinate.kill();
    await lock.close();
    await rm(o.lockPath, { force: true });
  }
}
