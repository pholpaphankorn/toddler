// Owns `toddler run` in a parent folder: finds the projects under it, starts one process per project, waits and reports. Leaves everything a project run does to the project's own process.
import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { configPath } from "../../domain/config/index.ts";
import { onStopSignal } from "../../infrastructure/sandbox/index.ts";

// A project run's exit code when its runner lock is held by another run.
export const lockRefusedExit = 75;

// Direct child folders that are initialised projects, sorted by name; hidden folders are skipped.
export function projectsUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => join(dir, e.name))
    .filter((path) => existsSync(configPath(path)))
    .sort();
}

export function outcomeWord(code: number | null, signal?: string | null) {
  if (code === 0) return "finished";
  if (code === lockRefusedExit) return "refused (lock held by another run)";
  if (code === 130 || signal) return "stopped";
  return `failed (exit ${code})`;
}

export interface ParentOptions {
  projects: string[];
  args: string[]; // the arguments after `toddler`, such as `run --loop review`
  spawn?: typeof nodeSpawn;
  main?: string;
  proc?: Pick<NodeJS.Process, "on" | "removeListener">;
  out?: (line: string) => void;
}

// Runs every project as its own process and resolves with one outcome line per project.
export async function runParent(o: ParentOptions): Promise<string[]> {
  const spawn = o.spawn ?? nodeSpawn;
  const main =
    o.main ?? fileURLToPath(new URL("../../main.ts", import.meta.url));
  const out = o.out ?? ((line: string) => console.log(line));
  const children = new Set<ReturnType<typeof nodeSpawn>>();
  // Each child has its own process group, so a terminal Ctrl+C reaches only the parent, which forwards it once.
  const offStop = onStopSignal((signal) => {
    for (const child of children) child.kill(signal);
  }, o.proc);
  try {
    return await Promise.all(
      o.projects.map(
        (project) =>
          new Promise<string>((resolve) => {
            const name = basename(project);
            const child = spawn(process.execPath, [main, ...o.args], {
              cwd: project,
              detached: true,
              stdio: ["ignore", "pipe", "pipe"],
            });
            children.add(child);
            for (const stream of [child.stdout, child.stderr]) {
              let rest = "";
              stream?.on("data", (chunk: Buffer | string) => {
                const lines = (rest + chunk).split("\n");
                rest = lines.pop() ?? "";
                for (const line of lines) out(`[${name}] ${line}`);
              });
              stream?.on("end", () => rest && out(`[${name}] ${rest}`));
            }
            const done = (word: string) => {
              children.delete(child);
              resolve(`${name}: ${word}`);
            };
            child.on("error", (e) => done(`failed (${e.message})`));
            child.on("close", (code, signal) =>
              done(outcomeWord(code, signal)),
            );
          }),
      ),
    );
  } finally {
    offStop();
  }
}
