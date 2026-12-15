#!/usr/bin/env node
import { defaults, modelsForProvider, providers } from "./config.ts";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, loadConfig, type Config } from "./config.ts";
import { command } from "./process.ts";
import { providerAdapters } from "./providers/index.ts";
import { claudeLoginSource } from "./providers/claude.ts";
import {
  codexLoginSource,
  codexSignIn,
  codexSignOut,
} from "./providers/codex.ts";
import { MachineStore, loginMode } from "./machine.ts";
import { StreamQuota } from "./stream-quota.ts";
import {
  readUsage,
  sharedUsage,
  Quotas,
  loadStopConditions,
  type Reading,
  type Window,
} from "./quota.ts";
import { ScopeError } from "./providers/shared.ts";
import { RunLog, runSession } from "./session.ts";
import { Runner, httpsProbe } from "./runner.ts";
import { writeSummary } from "./summary.ts";
import { loadState, saveState } from "./jobs.ts";
import { Stage } from "./stage.ts";
import { realClock, type Clock } from "./scheduler.ts";
import { builtinRankers, loadRanker } from "./rankers/index.ts";
import { bundledSkillsPath, indexSkills } from "./skills.ts";
import { planJson, planText, previewFill } from "./plan.ts";
import { connect } from "./forge.ts";
import {
  sandboxEnv,
  gitIdentity,
  identityEnv,
  serverGitCheck,
  serverStartup,
  withForgeCli,
  withCredentialHelper,
} from "./gitauth.ts";
import { command as runCommand, type Command } from "./process.ts";
import { smokeForge } from "./smoke-forge.ts";
import { commitOnly, writeKit } from "./kit/index.ts";
import { createInterface } from "node:readline/promises";

const usage =
  "Usage: toddler [init|setup|doctor|plan|run|login codex|logout codex|skill <name>|smoke [codex|claude]|smoke forge <github|gitlab> <scratch-repository>]";
// This runner uses subscriptions exclusively; avoid accidental metered API use.
for (const key of ["OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY"])
  delete process.env[key];

// Run a script bundled with toddler from the current directory, passing its exit code through.
function script(file: string, args: string[] = []) {
  const path = fileURLToPath(new URL(`../scripts/${file}`, import.meta.url));
  const result = spawnSync(process.execPath, [path, ...args], {
    stdio: "inherit",
  });
  process.exitCode = result.status ?? 1;
}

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
function signIn(cli: string, status: string[], login: string[]) {
  if (spawnSync(cli, status, { stdio: "ignore" }).status === 0)
    return console.log(`${cli}: signed in`);
  console.log(`${cli}: signing in…`);
  const ok = spawnSync(cli, login, { stdio: "inherit" }).status === 0;
  console.log(`${cli}: ${ok ? "signed in" : "not signed in"}`);
}

// Server mode keeps Codex's login in the toddler home, so setup checks that, never ~/.codex.
function codexServerSetup() {
  const source = codexLoginSource();
  if (source.includes("holds a login"))
    console.log(`codex: signed in (${source})`);
  else
    console.log(
      "codex: no login in the toddler home; run toddler login codex (or set CODEX_AUTH_JSON_FILE to seed it)",
    );
}

// Has an agent propose the empty install, format and verify commands and writes those that pass. Returns lines to print.
async function proposeCommands(
  root: string,
  path: string,
  project: { install: string; format?: string; verify: string },
): Promise<string> {
  try {
    const config = loadConfig(root, { checkSkillNames: false });
    const stage = await sandboxedStage(config, root, { ...realClock });
    const { commands, notes } = await stage.proposeCommands({
      install: project.install,
      format: project.format ?? "",
      verify: project.verify,
    });
    Object.assign(project, commands);
    await writeFile(path, `${JSON.stringify(project, null, 2)}\n`);
    const written = Object.entries(commands).map(
      ([field, text]) => `Wrote ${field}: ${text}`,
    );
    return `\n${[...written, ...notes].join("\n")}`.trimEnd();
  } catch (error) {
    return `\nCommands not proposed: ${(error as Error).message}`;
  }
}

async function init(root: string) {
  const path = configPath(root);
  if (existsSync(path)) {
    console.log(`${path} already exists.`);
    return;
  }
  let repository: string | undefined;
  let forge = "none";
  // Name the push remote: with no argument gh prefers an `upstream` remote, so a fork got its parent.
  let pushUrl: string[] = [];
  try {
    pushUrl = [
      await command("git", ["remote", "get-url", defaults.remote], {
        cwd: root,
      }),
    ];
  } catch {
    /* No such remote: let the CLI pick. */
  }
  try {
    repository = await command("gh", [
      "repo",
      "view",
      ...pushUrl,
      "--json",
      "nameWithOwner",
      "--jq",
      ".nameWithOwner",
    ]);
    if (repository) forge = "github";
  } catch {
    /* Try GitLab next. */
  }
  if (!repository) {
    try {
      repository = await command("glab", [
        "repo",
        "view",
        ...pushUrl,
        "--output",
        "json",
        "--jq",
        ".path_with_namespace",
      ]);
      if (repository) forge = "gitlab";
    } catch {
      /* Neither CLI could identify the repository. */
    }
  }
  let remotes = "";
  if (!repository) {
    try {
      remotes = await command("git", ["remote"], { cwd: root });
    } catch {
      /* Not a git repository. */
    }
  }
  await mkdir(join(root, ".sandcastle"), { recursive: true });
  const project = repository
    ? { forge, repository, install: "", verify: "" }
    : { forge: "none", install: "", verify: "" };
  await writeFile(path, `${JSON.stringify(project, null, 2)}\n`);
  const created = [".sandcastle/config.json"];
  const proposal = await proposeCommands(root, path, project);
  const ignore = join(root, ".sandcastle/.gitignore");
  if (!existsSync(ignore)) {
    await writeFile(
      ignore,
      ".env\nlogs/\nworktrees/\nstate.json\nstate.json.tmp\nrunner.lock\n",
    );
    created.push(".sandcastle/.gitignore");
  }
  const committed = commitOnly(root, created, "toddler: add config", "config");
  console.log(`Wrote ${path} for ${repository ?? "local issues (no forge repository found)"}.${remotes ? `\nGit remote(s) ${remotes.replaceAll("\n", ", ")} could not be read. Log in with gh or glab and rerun toddler init (remove the generated config first).` : ""}
${committed}${proposal}
Next:${repository ? `\n  0. Label issues ${defaults.issueLabel} or set \"issues\": \"files\".` : `\n  0. Write issues as .sandcastle/specs/<spec-number>-<slug>/issues/<number>-<slug>.md files (spec in spec.md beside issues/), labelled ${defaults.issueLabel} (files without it are drafts). Nothing is pushed. Approved work is fast-forwarded into the base branch; set "autoMerge": false to stop at approved.`}
  1. Optionally set "install" to a shell command that installs dependencies in each new sandbox (e.g. "npm ci"),
     and "verify" to a shell command that checks this project inside the sandbox (e.g. "npm test").
  2. Optionally put stack-specific agent notes in AGENTS.md or CLAUDE.md; agents read them from the worktree.
  3. Then run: toddler setup`);
}

async function doctor(config: Config, root: string) {
  let failures = 0;
  const check = async (name: string, action: () => Promise<string>) => {
    try {
      console.log(`OK   ${name}: ${await action()}`);
    } catch (error) {
      failures++;
      console.log(`FAIL ${name}: ${(error as Error).message}`);
    }
  };
  await check(
    "Login",
    async () =>
      `${loginMode()} (Claude: ${claudeLoginSource()}; Codex: ${codexLoginSource()})`,
  );
  await check("Ranking", async () => {
    await loadRanker(root, config);
    return builtinRankers.includes(config.ranking)
      ? `${config.ranking} (built-in)`
      : config.ranking;
  });
  for (const name of config.stopConditions)
    await check(`Stop condition ${name}`, async () => {
      await loadStopConditions(root, { ...config, stopConditions: [name] });
      return name;
    });
  await check("Sandcastle", async () => {
    await import("@ai-hero/sandcastle");
    return "installed";
  });
  await check("Seatbelt", async () => {
    const { seatbelt } = await import("@ai-hero/sandcastle/sandboxes/seatbelt");
    seatbelt();
    return "available (never falls back to unsandboxed execution)";
  });
  if (loginMode() === "server") {
    const report = await serverGitCheck({ root, forge: config.forge });
    for (const warning of report.warnings) console.log(`WARN Git: ${warning}`);
    for (const failure of report.failures) {
      failures++;
      console.log(`FAIL Git: ${failure}`);
    }
    if (!report.failures.length)
      console.log(
        "OK   Git: no persisted credential; token via credential helper",
      );
  }
  const doctorGh =
    loginMode() === "server" && config.forge !== "none"
      ? withForgeCli(runCommand, config.forge)
      : undefined;
  for (const [name, action] of connect(
    root,
    config,
    undefined,
    doctorGh,
  ).forge.doctorChecks(config))
    await check(name, action);
  for (const provider of config.providers) {
    await check(`${provider} login`, async () => {
      await providerAdapters[provider].login();
      return "subscription credentials available (not displayed)";
    });
    await check(`${provider} quota`, async () => {
      let reading: Reading;
      try {
        reading = await readUsage(provider, config);
      } catch (error) {
        if (!(error instanceof ScopeError)) throw error;
        const streams = new StreamQuota(new MachineStore());
        const known = await streams.reading(provider);
        const warning = await streams.warning(provider);
        if (warning) console.log(warning);
        if (!known)
          return "unknown until a Claude stage ends (login has no usage scope; read from stage streams)";
        reading = known;
      }
      const describe = (window: Window | null) =>
        window
          ? `${window.remainingPercent}% remaining, resets ${window.resetsAt === null ? "unknown" : new Date(window.resetsAt * 1000).toISOString()}`
          : "no limit";
      const buckets = Object.entries(reading.weeklyByModel).map(
        ([label, window]) =>
          `${label}: ${describe(window)}${modelsForProvider(config, provider).some((model) => providerAdapters[provider].modelMatches(label, model)) ? "" : " (no configured model matches)"}`,
      );
      return [
        `five-hour: ${describe(reading.fiveHour)}`,
        `weekly: ${describe(reading.weekly)}`,
        ...buckets,
      ].join("; ");
    });
    await check(`${provider} CLI`, () => providerAdapters[provider].version());
  }
  for (const provider of providers) {
    const adapter = providerAdapters[provider];
    const models = modelsForProvider(config, provider);
    for (const [name, action] of adapter.doctorChecks(models))
      await check(name, action);
    for (const note of adapter.doctorNotes(models)) console.log(note);
  }
  process.exitCode = failures ? 1 : 0;
}

// The sandbox every stage and verify runs in; only `toddler run` needs one.
async function sandboxedStage(
  config: Config,
  root: string,
  clock: Clock,
  streams?: StreamQuota,
) {
  const { seatbelt } = await import("@ai-hero/sandcastle/sandboxes/seatbelt");
  // Sandcastle imports declared .env keys into the sandbox. These belong to
  // the host only; agents use their private homes and subscription credentials.
  const sandboxProvider = seatbelt({
    mounts: [
      {
        hostPath: bundledSkillsPath,
        sandboxPath: bundledSkillsPath,
        readonly: true,
      },
    ],
    env: {
      CODEX_HOME: "",
      CLAUDE_CONFIG_DIR: "",
      CODEX_USAGE_COMMAND: "",
      CLAUDE_USAGE_COMMAND: "",
      CLAUDE_USAGE_TOKEN_COMMAND: "",
      OPENAI_API_KEY: "",
      CODEX_API_KEY: "",
      ANTHROPIC_API_KEY: "",
      ...sandboxEnv(loginMode() === "server" ? gitIdentity() : undefined),
    },
  });
  return new Stage({
    sandcastle: await import("@ai-hero/sandcastle"),
    sandboxProvider,
    config,
    root,
    git: serverGit(config),
    providers: providerAdapters,
    clock,
    recordStream: (provider, limits) =>
      streams?.record(provider, limits, () =>
        providerAdapters[provider].version(),
      ),
  });
}

// In server mode git gets the forge token through a credential helper; host mode is untouched.
const serverGit = (config: Config): Command =>
  loginMode() === "server" && config.forge !== "none"
    ? withCredentialHelper(runCommand, config.forge)
    : runCommand;

async function main() {
  const mode = process.argv[2] ?? "run";
  if (mode === "skill") {
    const index = indexSkills();
    const folder = index.get(process.argv[3] ?? "");
    if (!folder) {
      console.error(`Bundled skills: ${[...index.keys()].sort().join(", ")}`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(readFileSync(join(folder, "SKILL.md"), "utf8"));
    return;
  }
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
  if (!["init", "setup", "doctor", "plan", "run"].includes(mode))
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
  if (mode === "init") return init(root);
  if (mode === "setup") {
    if (!existsSync(configPath(root)))
      throw new Error("No .sandcastle/config.json: run `toddler init` first");
    const config = loadConfig(root, { checkSkillNames: false });
    for (const line of writeKit(root, config)) console.log(line);
    await askSessions(root);
    const forge = connect(root, config).forge;
    forge.signIn?.(signIn);
    for (const provider of providers)
      if (!config.providers.includes(provider))
        console.log(`${provider}: skipped (no role uses it)`);
      else {
        const entry = providerAdapters[provider].signIn;
        if (provider === "codex" && loginMode() === "server")
          codexServerSetup();
        else signIn(entry.command, entry.status, entry.login);
      }
    if (config.issues === "forge")
      for (const label of (await forge.setupLabels?.()) ?? [])
        console.log(
          label.operation === "conflict"
            ? `Label casing conflict: ${label.name}`
            : `Could not ${label.operation === "lookup" ? "look up" : "create"} label: ${label.name}`,
        );
    return doctor(config, root);
  }
  const config = loadConfig(root, { checkSkillNames: mode !== "doctor" });
  if (mode === "doctor") return doctor(config, root);
  let forgeCli: Command | undefined;
  if (mode === "run" && loginMode() === "server") {
    forgeCli = await serverStartup({
      root,
      forge: config.forge,
      run: runCommand,
      warn: console.warn,
    });
    const id = gitIdentity();
    if (id) Object.assign(process.env, identityEnv(id));
  }
  const ranker = await loadRanker(root, config);
  const stopConditions = await loadStopConditions(root, config);
  const statePath = join(root, ".sandcastle/state.json");
  const state = loadState(statePath, config.repository);
  const machine = new MachineStore();
  const streams = new StreamQuota(machine);
  const quotas = new Quotas(config, sharedUsage(machine), stopConditions);
  quotas.stream = streams;
  const clock = { ...realClock };
  const server = loginMode() === "server";
  const forIndex = process.argv.indexOf("--for");
  let deadline: number | undefined;
  if (forIndex >= 0) {
    const minutes = Number(process.argv[forIndex + 1]);
    if (!(minutes > 0))
      throw new Error("--for needs a number of minutes above 0");
    deadline = clock.now() + minutes * 60_000;
  }
  const runner = new Runner({
    root,
    git: serverGit(config),
    gh: forgeCli,
    config,
    quotas,
    stage:
      mode === "run"
        ? await sandboxedStage(config, root, clock, streams)
        : undefined,
    clock,
    probe:
      config.forge === "none"
        ? undefined
        : httpsProbe(
            config.forge === "github"
              ? "github.com"
              : spawnSync("glab", ["config", "get", "host"], {
                  encoding: "utf8",
                }).stdout?.trim() || "gitlab.com",
          ),
    ranker,
    state,
    timingPath: join(root, ".sandcastle/logs/timing.jsonl"),
    cleanLeftovers: mode === "run",
    deadline,
    server,
    save: () => saveState(statePath, state),
  });
  if (mode === "plan") {
    await quotas.refresh();
    if (runner.tracker.readFrom) await runner.defaultBranch(true);
    const pass = previewFill(
      runner.scheduler,
      await runner.candidates(),
      state.jobs,
    );
    console.log(
      process.argv.includes("--json")
        ? JSON.stringify(planJson(runner.scheduler, pass), null, 2)
        : planText(runner.scheduler, pass),
    );
    return;
  }
  await runner.forge.validatePushRemote?.(command);
  const version: string =
    JSON.parse(
      readFileSync(
        fileURLToPath(new URL("../package.json", import.meta.url)),
        "utf8",
      ),
    ).version ?? "unversioned";
  const stamp = new Date().toISOString().replaceAll(":", "-");
  const outcome = await runSession({
    runner,
    quotas,
    lockPath: join(root, ".sandcastle/runner.lock"),
    log: new RunLog(join(root, ".sandcastle/logs", `run-${stamp}.log`)),
    version,
    providers: config.providers,
    baseBranch: () => runner.defaultBranch(),
    // A provider with no login is stopped until a host login check passes; the other carries on.
    prepare: async () => {
      for (const provider of config.providers) {
        try {
          await providerAdapters[provider].login();
        } catch (error) {
          const named = loginMode() === "server" && provider === "codex";
          quotas.loginStop(
            provider,
            named ? (error as Error).message : "no login",
          );
        }
      }
    },
  });
  if (server || deadline !== undefined)
    console.log(`Summary written to ${writeSummary(outcome, root, stamp)}`);
}
main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
