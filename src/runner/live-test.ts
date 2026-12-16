import { spawn, execFile as execFileCallback } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { logTail } from "../logtail.ts";

const execFile = promisify(execFileCallback);

// A detached worktree pins the command to the landed commit, independent of the host checkout.
export async function liveTest(
  root: string,
  sha: string,
  signal: AbortSignal,
  timeoutMs = 30 * 60_000,
) {
  const directory = await mkdtemp(join(root, ".sandcastle-live-"));
  let added = false;
  try {
    await execFile("git", ["worktree", "add", "--detach", directory, sha], {
      cwd: root,
    });
    added = true;
    let config: { liveTest?: unknown };
    try {
      config = JSON.parse(
        await readFile(join(directory, ".sandcastle/config.json"), "utf8"),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    if (config.liveTest === undefined || config.liveTest === "")
      return undefined;
    if (typeof config.liveTest !== "string")
      throw new Error("Invalid landed liveTest command");
    const command = config.liveTest;
    if (!command.trim()) return undefined;
    signal.throwIfAborted();
    const result = await new Promise<{ passed: boolean; tail: string }>(
      (resolve, reject) => {
        const child = spawn("/bin/sh", ["-c", command], {
          cwd: directory,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        const append = (chunk: Buffer) => {
          output = (output + chunk.toString()).slice(-131072);
        };
        child.stdout.on("data", append);
        child.stderr.on("data", append);
        const stop = () => {
          if (child.pid) {
            try {
              process.kill(-child.pid, "SIGKILL");
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ESRCH")
                throw error;
            }
          }
        };
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          stop();
        }, timeoutMs);
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
        child.on("error", (error) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", stop);
          reject(error);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", stop);
          if (signal.aborted) reject(signal.reason);
          else
            resolve({
              passed: code === 0 && !timedOut,
              tail: logTail(
                output + (timedOut ? "\nLive test timed out." : ""),
              ),
            });
        });
      },
    );
    return result;
  } finally {
    try {
      if (added)
        await execFile("git", ["worktree", "remove", "--force", directory], {
          cwd: root,
        });
      await rm(directory, { recursive: true, force: true });
    } catch (error) {
      console.error(
        `[live test] cleanup failed for ${directory}: ${(error as Error).message}`,
      );
    }
  }
}
