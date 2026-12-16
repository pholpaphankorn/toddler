// Owns the command dispatch: which command body runs for the arguments. Leaves every command body to its own file in this folder.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, loadConfig } from "../config/index.ts";
import { command } from "../process.ts";
import { loginMode } from "../machine.ts";
import { codexSignIn, codexSignOut } from "../providers/codex/index.ts";
import { init } from "./init.ts";
import { doctor } from "./doctor.ts";
import { setup } from "./setup.ts";
import { run } from "./run.ts";
import { backfillTiming } from "../timing-backfill.ts";
import { skill } from "./skill.ts";
import { smokeForge } from "./smoke-forge.ts";

const usage =
  "Usage: toddler [init|setup|doctor|plan|run|backfill|login codex|logout codex|skill <name>|smoke [codex|claude]|smoke forge <github|gitlab> <scratch-repository>]";

// Run a script bundled with toddler from the current directory, passing its exit code through.
function script(file: string, args: string[] = []) {
  const path = fileURLToPath(new URL(`../../scripts/${file}`, import.meta.url));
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
  let root: string;
  try {
    root = await command("git", ["rev-parse", "--show-toplevel"]);
  } catch {
    throw new Error("Run toddler inside the git repository it should work on");
  }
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
  return run(mode, root, config);
}
