// Owns taking the runner lock and clearing a stale one; leaves the run log and the run itself to other files.
import { readFileSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import type { Pids } from "../machine.ts";
import type { RunLog } from "./run-log.ts";

export class LockHeldError extends Error {}

// Takes the lock. A lock whose pid is alive with the recorded start time refuses;
// a dead pid, or one reused by another process, is cleared as stale.
export async function takeLock(path: string, pids: Pids, log: RunLog) {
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
      throw new LockHeldError(
        `Runner lock held by run ${first.trim() || "unknown"} (.sandcastle/runner.lock)`,
      );
    rmSync(path, { force: true });
    log.line(`cleared stale lock left by run ${pid}`);
  }
}
