// Owns `toddler doctor`: running and printing the health checks. Leaves what each check does to the config, sandbox, forge and provider modules.
import { modelsForProvider, providers, type Config } from "../config/index.ts";
import { command as runCommand } from "../process.ts";
import { checkSandbox, sandboxOwnedEnvironmentKeys } from "../sandbox.ts";
import { providerAdapters } from "../providers/index.ts";
import { claudeLoginSource } from "../providers/claude/index.ts";
import { codexLoginSource } from "../providers/codex/index.ts";
import { MachineStore, loginMode } from "../machine.ts";
import { StreamQuota } from "../stream-quota.ts";
import { loadStopConditions } from "../quota/index.ts";
import { readUsage, type Reading, type Window } from "../quota/index.ts";
import { ScopeError } from "../providers/index.ts";
import { builtinRankers, loadRanker } from "../rankers/index.ts";
import { connect } from "../forge/index.ts";
import { envFileKeys } from "../sandbox/index.ts";
import { stageEnvironment } from "./sandbox-env.ts";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  serverGitCheck,
  withCredentialHelper,
  withForgeCli,
} from "../gitauth.ts";
import {
  configPath,
  machineRulesFile,
  resolveParentControl,
  rulesForBase,
} from "../config/index.ts";

export async function doctor(config: Config, root: string) {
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
  await check("Sandbox", () => checkSandbox());
  let gitSafe = true;
  if (loginMode() === "server") {
    const report = await serverGitCheck({ root, forge: config.forge });
    for (const warning of report.warnings) console.log(`WARN Git: ${warning}`);
    for (const failure of report.failures) {
      failures++;
      console.log(`FAIL Git: ${failure}`);
    }
    gitSafe = report.failures.length === 0;
    if (gitSafe)
      console.log(
        "OK   Git: no persisted credential; token via credential helper",
      );
  }
  const doctorGh =
    loginMode() === "server" && config.forge !== "none"
      ? withForgeCli(runCommand, config.forge)
      : undefined;
  const git = async (file: string, args: string[] = [], options = {}) => {
    if (
      loginMode() !== "server" ||
      config.forge === "none" ||
      args[0] !== "fetch"
    )
      return runCommand(file, args, options);
    const remote = (
      await runCommand("git", ["remote", "get-url", config.remote], {
        cwd: root,
      })
    ).trim();
    let host: string;
    try {
      const url = new URL(remote);
      if (url.protocol !== "https:" && url.protocol !== "http:")
        return runCommand(file, args, options);
      if (
        url.pathname
          .replace(/^\//, "")
          .replace(/\.git\/?$/, "")
          .replace(/\/$/, "") !== config.repository
      )
        throw new Error(
          "Configured fetch remote does not match the forge repository",
        );
      host = url.origin;
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      return runCommand(file, args, options);
    }
    return withCredentialHelper(
      runCommand,
      config.forge,
      process.env,
      host,
    )(file, args, options);
  };
  const forge = connect(root, config, git, doctorGh).forge;
  let rules: Config["parentControl"];
  let rulesResolved = false;
  try {
    if (!gitSafe) throw new Error("Git checks failed; base fetch skipped");
    const unborn =
      config.forge === "none" &&
      spawnSync("git", ["rev-parse", "--verify", "-q", "HEAD"], { cwd: root })
        .status === 1 &&
      spawnSync("git", ["symbolic-ref", "-q", "HEAD"], { cwd: root }).status ===
        0;
    rules = unborn
      ? resolveParentControl(root, { local: true })
      : (
          await rulesForBase(
            () => forge.base(),
            (ref) => resolveParentControl(root, { ref }),
          )
        ).rules;
    rulesResolved = true;
  } catch (error) {
    await check("Parent control", async () => {
      throw error;
    });
  }
  if (rulesResolved && !rules) {
    await check("Parent control", async () => "no rules set (default)");
  } else if (rules) {
    const sources = (field: keyof typeof rules.from) =>
      rules.from[field]
        ?.map((source) =>
          source === "project" ? configPath(root) : machineRulesFile(),
        )
        .join(", ") ?? "no rule set (default)";
    await check(
      "Parent control internet",
      async () => `${rules.internet} (${sources("internet")})`,
    );
    await check(
      "Parent control blockSites",
      async () =>
        `${rules.blockSites.length ? rules.blockSites.join(", ") : "none"} (${sources("blockSites")})`,
    );
    await check(
      "Parent control allowSites",
      async () =>
        `${rules.allowSites.length ? rules.allowSites.map((list) => `[${list.join(", ")}]`).join(" and ") : "none"} (${sources("allowSites")})`,
    );
    await check(
      "Parent control localhost",
      async () => `${rules.localhost} (${sources("localhost")})`,
    );
    await check(
      "Parent control keychain",
      async () => `${rules.keychain} (${sources("keychain")})`,
    );
  }
  await check("Env file", async () => {
    const proxy = { port: 1, stop: async () => {} };
    const blanked = Object.entries(stageEnvironment(root, proxy))
      .filter(([, value]) => value === "")
      .map(([key]) => key);
    const keys = envFileKeys(root).filter(
      (key) => blanked.includes(key) && !sandboxOwnedEnvironmentKeys.has(key),
    );
    const builtIn = Object.entries(stageEnvironment(undefined, proxy))
      .filter(([key, value]) => value === "" && blanked.includes(key))
      .map(([key]) => key);
    return `blanked in the sandbox from ${join(root, ".sandcastle/.env")}: ${keys.length ? keys.join(", ") : "none"}; built-in and sandbox keys: ${builtIn.join(", ")}`;
  });
  for (const [name, action] of forge.doctorChecks(config))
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
    if (provider === "claude") {
      const lifetime = await providerAdapters.claude
        .loginLifetime()
        .catch(() => undefined);
      if (lifetime) console.log(lifetime);
    }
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
