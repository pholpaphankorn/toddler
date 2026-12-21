// Owns `toddler setup`: the kit, the sessions question and provider sign-in. Leaves the final health report to doctor.ts.
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import {
  configPath,
  loadConfig,
  providers,
} from "../../domain/config/index.ts";
import { providerAdapters } from "../../adapters/providers/index.ts";
import {
  settingsFile,
  writeMachineDefaults,
} from "../../infrastructure/utils/index.ts";
import { connect } from "../../adapters/forge/index.ts";
import { trackerFacts } from "../../adapters/tracker/index.ts";
import { writeKit } from "../../adapters/kit/index.ts";
import { doctor } from "./doctor.ts";

// Asks once whether toddler may read session timestamps, and keeps the answer in the config; a setup with no terminal asks nothing and leaves sessions unread.
async function askSessions(root: string) {
  const path = configPath(root);
  const project = JSON.parse(readFileSync(path, "utf8"));
  if (project.readSessions !== undefined || !process.stdin.isTTY) return;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(
    "May toddler read the timestamps of this repository's Claude Code and Codex sessions that mention an adult issue, to time it? It keeps timestamps, never session content. [y/N] ",
  );
  rl.close();
  project.readSessions = /^y/i.test(answer.trim());
  await writeFile(path, `${JSON.stringify(project, null, 2)}\n`);
}

// One setup login step: the CLI's signed-in check, else its login with the terminal
// attached. A failed or cancelled login is reported and setup goes on.
export function signIn(cli: string, status: string[], login: string[]) {
  if (spawnSync(cli, status, { stdio: "ignore" }).status === 0)
    return console.log(`${cli}: signed in`);
  console.log(`${cli}: signing in…`);
  const ok = spawnSync(cli, login, { stdio: "inherit" }).status === 0;
  console.log(`${cli}: ${ok ? "signed in" : "not signed in"}`);
}

export async function setup(root: string) {
  if (!existsSync(configPath(root)))
    throw new Error("No .sandcastle/config.json: run `toddler init` first");
  const config = loadConfig(root, { checkSkillNames: false });
  for (const line of writeKit(root, config)) console.log(line);
  console.log(
    writeMachineDefaults()
      ? `Machine settings: wrote ${settingsFile()} with the shared limits' defaults; edit it to change them for every project on this machine`
      : `Machine settings: kept ${settingsFile()} (shared limits for every project on this machine)`,
  );
  await askSessions(root);
  const forge = connect(root, config).forge;
  forge.signIn?.(signIn);
  for (const provider of providers)
    if (!config.providers.includes(provider))
      console.log(`${provider}: skipped (no role uses it)`);
    else {
      providerAdapters[provider].signInWith((entry) =>
        signIn(entry.command, entry.status, entry.login),
      );
    }
  if (trackerFacts[config.issues].onForge)
    for (const label of (await forge.setupLabels?.()) ?? [])
      console.log(
        label.operation === "conflict"
          ? `Label casing conflict: ${label.name}`
          : `Could not ${label.operation === "lookup" ? "look up" : "create"} label: ${label.name}`,
      );
  return doctor(config, root);
}
