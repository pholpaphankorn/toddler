import { spawn as nodeSpawn } from "node:child_process";
import { appendFileSync, rmSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { onStopSignal } from "./agents.ts";
import { endReason, summarize, type RunOutcome } from "./outcome.ts";

// A run's own log: one synchronous append per line, so a crash loses nothing.
export class RunLog {
  path: string;
  constructor(path: string) {
    this.path = path;
  }
  line(text: string) {
    appendFileSync(this.path, `${new Date().toISOString()} ${text}\n`);
  }
}

// The slice of `process` a session uses; tests pass an EventEmitter-backed stand-in.
export type Proc = Pick<
  NodeJS.Process,
  "on" | "removeListener" | "pid" | "exit" | "exitCode"
>;

export interface SessionOptions {
  runner: { interrupted: boolean; run(base: string): Promise<RunOutcome> };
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
}

// Everything around one run: lock, log, caffeinate, and the signals and crashes that end it.
export async function runSession(o: SessionOptions): Promise<RunOutcome> {
  const proc = o.proc ?? process;
  const { log } = o;
  let lock;
  try {
    lock = await open(o.lockPath, "wx", 0o600);
  } catch {
    throw new Error(
      "Runner lock exists. Check the PID in .sandcastle/runner.lock before removing a stale lock",
    );
  }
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
  const stop = (signal: NodeJS.Signals) => {
    log.line(`signal received: ${signal}`);
    if (stopping) {
      if (signal === "SIGHUP") return;
      log.line("run ended: interrupted (forced)");
      cleanup();
      return proc.exit(130);
    }
    stopping = true;
    if (signal === "SIGHUP") reason = "terminal closed";
    o.runner.interrupted = true;
    o.quotas.stop();
    proc.exitCode = 130;
  };
  const offStop = onStopSignal(stop, proc);
  const crash = (error: unknown) => {
    const err = error instanceof Error ? error : new Error(String(error));
    const outcome: RunOutcome = {
      stop: { kind: "crashed", error: err },
      sleptMs: 0,
      landed: [],
      waiting: [],
      attention: [],
    };
    log.line(`crash: ${err.stack ?? err.message}`);
    log.line(`run ended: ${endReason(outcome.stop)}`);
    console.error(err.stack ?? err.message);
    console.log(summarize(outcome).lines[0]);
    cleanup();
    proc.exit(1);
  };
  proc.on("uncaughtException", crash);
  proc.on("unhandledRejection", crash);
  try {
    await lock.writeFile(`${proc.pid}\n`);
    const baseBranch = await o.baseBranch();
    log.line(
      `toddler ${o.version} pid ${proc.pid} providers ${o.providers.join(",")} base ${baseBranch}`,
    );
    await o.prepare?.();
    const outcome = await o.runner.run(baseBranch);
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
    log.line(`run ended: ${ended}`);
    return outcome;
  } catch (error) {
    log.line(`run ended: ${(error as Error).message}`);
    throw error;
  } finally {
    offStop();
    proc.removeListener("uncaughtException", crash);
    proc.removeListener("unhandledRejection", crash);
    proc.removeListener("exit", cleanup);
    caffeinate.kill();
    await lock.close();
    await rm(o.lockPath, { force: true });
  }
}
