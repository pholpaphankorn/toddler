// Owns `toddler doctor`: running and printing the health checks. Leaves what each check does to the config, sandbox, forge and provider modules.
import {
  modelsForProvider,
  providers,
  type Config,
} from "../../domain/config/index.ts";
import { command as runCommand } from "../../infrastructure/utils/index.ts";
import {
  checkSandbox,
  sandboxOwnedEnvironmentKeys,
} from "../../infrastructure/sandbox/index.ts";
import { providerAdapters } from "../../adapters/providers/index.ts";
import { claudeLoginSource } from "../../adapters/providers/claude/index.ts";
import { codexLoginSource } from "../../adapters/providers/codex/index.ts";
import { MachineStore, loginMode } from "../../infrastructure/utils/index.ts";
import {
  localDay,
  readNight,
  renderLimits,
  renderNight,
} from "../../domain/outcome/index.ts";
import { StreamQuota } from "../../domain/quota/index.ts";
import { loadSleepConditions } from "../../domain/quota/index.ts";
import {
  readUsage,
  type Reading,
  type Window,
} from "../../domain/quota/index.ts";
import { ScopeError } from "../../adapters/providers/index.ts";
import { builtinRankers, loadRanker } from "../../domain/rankers/index.ts";
import { connect, forgeFacts } from "../../adapters/forge/index.ts";
import { envFileKeys } from "../../infrastructure/sandbox/index.ts";
import { stageEnvironment } from "./sandbox-env.ts";
import { join } from "node:path";
import { serverGitCheck, withForgeCli } from "../../adapters/forge/index.ts";
import { serverGit } from "./wiring.ts";
import {
  configPath,
  machineRulesFile,
  resolveParentControl,
  rulesForBase,
} from "../../domain/config/index.ts";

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
  await check("Shared limits", async () => renderLimits());
  await check("Night summary", async () => {
    const day = localDay(Date.now());
    return renderNight(await readNight(new MachineStore()), day).join("\n");
  });
  for (const name of config.sleepConditions)
    await check(`Sleep condition ${name}`, async () => {
      await loadSleepConditions(root, { ...config, sleepConditions: [name] });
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
    loginMode() === "server" && !forgeFacts[config.forge].local
      ? withForgeCli(runCommand, config.forge)
      : undefined;
  const forge = connect(root, config, serverGit(config), doctorGh).forge;
  let rules: Config["parentControl"];
  let rulesResolved = false;
  try {
    if (!gitSafe) throw new Error("Git checks failed; base fetch skipped");
    rules = (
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
    const lifetime = await providerAdapters[provider]
      .loginLifetime()
      .catch(() => undefined);
    if (lifetime) console.log(lifetime);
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
