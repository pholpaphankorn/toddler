import { spawn, execFile as execFileCallback } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { logTail } from "../logtail.ts";

const execFile = promisify(execFileCallback);

// A detached worktree pins the command to the landed commit, independent of the host checkout.
export async function liveTest(
  root: string,
  sha: string,
  command: string,
  signal: AbortSignal,
) {
  const directory = await mkdtemp(join(root, ".sandcastle-live-"));
  let added = false;
  try {
    await execFile("git", ["worktree", "add", "--detach", directory, sha], {
      cwd: root,
    });
    added = true;
    const result = await new Promise<{ passed: boolean; tail: string }>(
      (resolve, reject) => {
        const child = spawn("/bin/sh", ["-c", command], {
          cwd: directory,
          signal,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        const append = (chunk: Buffer) => {
          output = (output + chunk.toString()).slice(-131072);
        };
        child.stdout.on("data", append);
        child.stderr.on("data", append);
        child.on("error", reject);
        child.on("close", (code) =>
          resolve({ passed: code === 0, tail: logTail(output) }),
        );
      },
    );
    return result;
  } finally {
    if (added)
      await execFile("git", ["worktree", "remove", "--force", directory], {
        cwd: root,
      });
    await rm(directory, { recursive: true, force: true });
  }
}
