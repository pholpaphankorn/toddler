// Owns running the configured live test in a detached worktree at the landed commit and capturing its output; leaves finding delivery and the testing session to other files.
import { spawn, execFile as execFileCallback } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { logTail } from "../../infrastructure/utils/index.ts";
import {
  command as runCommand,
  type Command,
} from "../../infrastructure/utils/index.ts";
import { realClock } from "../scheduler/index.ts";
import { pastWorktreeAdds } from "../../infrastructure/utils/index.ts";

const execFile = promisify(execFileCallback);

// A detached worktree pins the command to the landed commit, independent of the host checkout.
export async function liveTest(
  root: string,
  sha: string,
  signal: AbortSignal,
  timeoutMs = 30 * 60_000,
  git: Command = runCommand,
) {
  let directory = "";
  let added = false;
  try {
    let config: { liveTest?: unknown };
    try {
      const text = await git(
        "git",
        ["show", `${sha}:.sandcastle/config.json`],
        { cwd: root },
      );
      config = text ? JSON.parse(text) : {};
    } catch (error) {
      if (
        /does not exist in|exists on disk, but not in/.test(
          String((error as { stderr?: unknown }).stderr ?? error),
        )
      )
        return undefined;
      throw error;
    }
    if (config.liveTest === undefined || config.liveTest === "")
      return undefined;
    if (typeof config.liveTest !== "string")
      throw new Error("Invalid landed liveTest command");
    const command = config.liveTest;
    if (!command.trim()) return undefined;
    signal.throwIfAborted();
    directory = await mkdtemp(join(tmpdir(), "toddler-merge-"));
    await pastWorktreeAdds(
      "the live test's worktree add",
      () =>
        execFile("git", ["worktree", "add", "--detach", directory, sha], {
          cwd: root,
        }),
      realClock.wait,
    );
    added = true;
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
  } catch (error) {
    if (signal.aborted) throw error;
    return { passed: false, tail: logTail(String(error)) };
  } finally {
    try {
      if (added && directory)
        await execFile("git", ["worktree", "remove", "--force", directory], {
          cwd: root,
        });
      if (directory) await rm(directory, { recursive: true, force: true });
    } catch (error) {
      console.error(
        `[live test] cleanup failed for ${directory}: ${(error as Error).message}`,
      );
    }
  }
}
