// Owns the command dispatch: which command body runs for the arguments. Leaves every command body to its own file in this folder.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, loadConfig } from "../../domain/config/index.ts";
import { command } from "../../infrastructure/utils/index.ts";
import { loginMode } from "../../infrastructure/utils/index.ts";
import {
  codexSignIn,
  codexSignOut,
} from "../../adapters/providers/codex/index.ts";
import { init } from "./init.ts";
import { doctor } from "./doctor.ts";
import { setup } from "./setup.ts";
import { plan } from "./plan.ts";
import { run } from "./run.ts";
import { lockRefusedExit, projectsUnder, runParent } from "./parent-run.ts";
import { LockHeldError } from "../../orchestration/run/index.ts";
import { backfillTiming } from "../../domain/timing/index.ts";
import { skill } from "./skill.ts";
import { smokeForge } from "./smoke-forge.ts";

const usage =
  "Usage: toddler [init|setup|doctor|plan|run|backfill|login codex|logout codex|skill <name>|smoke [codex|claude]|smoke forge <github|gitlab> <scratch-repository>]";

// Run a script bundled with toddler from the current directory, passing its exit code through.
function script(file: string, args: string[] = []) {
  const path = fileURLToPath(
    new URL(`../../../scripts/${file}`, import.meta.url),
  );
  const result = spawnSync(process.execPath, [path, ...args], {
    stdio: "inherit",
  });
  process.exitCode = result.status ?? 1;
}

export async function main() {
  const mode = process.argv[2] ?? "run";
  if (mode === "skill") return skill(process.argv[3]);
  if (mode === "login" || mode === "logout") {
    if (process.argv[3] !== "codex")
      throw new Error(`Usage: toddler ${mode} codex`);
    if (mode === "login") process.exitCode = codexSignIn();
    else console.log(codexSignOut());
    return;
  }
  if (mode === "smoke" && process.argv[3] === "forge")
    return smokeForge(process.argv.slice(4));
  if (mode === "smoke") return script("smoke-agents.ts", process.argv.slice(3));
  if (!["init", "setup", "doctor", "plan", "run", "backfill"].includes(mode))
    throw new Error(usage);
  let root: string | undefined;
  try {
    root = await command("git", ["rev-parse", "--show-toplevel"]);
  } catch {
    /* not in a repository: maybe a parent folder, checked below */
  }
  if (mode === "run" && !(root && existsSync(configPath(root)))) {
    const projects = projectsUnder(process.cwd());
    if (projects.length) {
      const lines = await runParent({ projects, args: process.argv.slice(2) });
      for (const line of lines) console.log(line);
      if (lines.some((l) => !/: (finished|stopped|refused)/.test(l)))
        process.exitCode = 1;
      return;
    }
  }
  if (!root)
    throw new Error("Run toddler inside the git repository it should work on");
  process.chdir(root);
  if (existsSync(join(root, ".sandcastle/.env")))
    process.loadEnvFile(join(root, ".sandcastle/.env"));
  loginMode(); // an unknown TODDLER_LOGIN stops here
  if (mode === "backfill") {
    const { issues, stages } = await backfillTiming(
      root,
      join(root, ".sandcastle/logs/timing.jsonl"),
    );
    return console.log(
      `Wrote ${issues} issues and ${stages} stages (lines already there are skipped)`,
    );
  }
  if (mode === "init") return init(root);
  if (mode === "setup") {
    if (!existsSync(configPath(root)))
      throw new Error("No .sandcastle/config.json: run `toddler init` first");
    return setup(root);
  }
  const config = loadConfig(root, { checkSkillNames: mode !== "doctor" });
  if (mode === "doctor") return doctor(config, root);
  const args = process.argv.slice(3);
  try {
    return await (mode === "plan"
      ? plan(root, config, args)
      : run(root, config, args));
  } catch (error) {
    // A parent run reads this exit code as "refused".
    if (error instanceof LockHeldError) process.exitCode = lockRefusedExit;
    throw error;
  }
}
export * from "./plan-preview.ts";
