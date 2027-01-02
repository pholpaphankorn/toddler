// Owns the refusals for config values; leaves loading, merging with defaults and the config types to index.ts.
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { indexSkills } from "../../infrastructure/utils/index.ts";
import {
  machineDir,
  settingsFile,
  sharedLimits,
} from "../../infrastructure/utils/index.ts";
import { defaults, efforts, providers } from "./defaults.ts";
import { loopNames } from "./loops.ts";
import { refusal } from "./combinations.ts";
import type { Config, Provider } from "./index.ts";

// Refuses invalid values in the project's own settings, before they are merged with the defaults.
export function validateProject(
  root: string,
  path: string,
  project: any,
): void {
  for (const key of sharedLimits)
    if (project[key] !== undefined)
      throw new Error(
        `${path}: ${key} is a limit shared by every project; set it in the machine settings file ${settingsFile(machineDir())}`,
      );
  // Keys beyond the defaults that the config type also holds; a key outside both lists, such as a renamed or misspelt one, is refused rather than silently dropped.
  const known = new Set([
    ...Object.keys(defaults),
    "repository",
    "mergeMethod",
    "liveTest",
    "install",
    "format",
    "parentControl",
    "autoMerge",
  ]);
  if (project.verify !== undefined)
    throw new Error(
      `${path}: the verify setting was removed, and CI now does this: delete the "verify" line, run that command in CI, and make the CI check required on the base branch`,
    );
  for (const key of Object.keys(project))
    if (!known.has(key)) throw new Error(`${path}: unknown setting ${key}`);
  if (project.autoMerge !== undefined) {
    if (typeof project.autoMerge !== "boolean")
      throw new Error(`${path}: invalid autoMerge`);
    if (project.landing !== undefined)
      throw new Error(
        `${path}: set landing or the old autoMerge, not both; autoMerge: true is landing: request and false is landing: hold`,
      );
  }
  const isObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  for (const key of ["issueCap", "adultIssueCap"])
    if (project[key] !== undefined && !isObject(project[key]))
      throw new Error(`${path}: invalid ${key}`);
  if (
    project.askPaths !== undefined &&
    (!Array.isArray(project.askPaths) ||
      !project.askPaths.every(
        (p: unknown) => typeof p === "string" && p.trim(),
      ))
  )
    throw new Error(`${path}: askPaths must be a list of path patterns`);
  if (
    project.securityPaths !== undefined &&
    (!Array.isArray(project.securityPaths) ||
      !project.securityPaths.every(
        (p: unknown) => typeof p === "string" && p.trim(),
      ))
  )
    throw new Error(`${path}: securityPaths must be a list of path patterns`);
  if (project.roles !== undefined) {
    if (!isObject(project.roles)) throw new Error(`${path}: invalid roles`);
    for (const [role, settings] of Object.entries(project.roles)) {
      const rolePath = `roles.${role}`;
      if (!Object.hasOwn(defaults.roles, role) || !isObject(settings))
        throw new Error(`${path}: invalid ${rolePath}`);
      for (const [field, value] of Object.entries(settings)) {
        const fieldPath = `${rolePath}.${field}`;
        if (!["skills", "models", "efforts", "prompt"].includes(field))
          throw new Error(`${path}: invalid ${fieldPath}`);
        if (field === "prompt") {
          if (typeof value !== "string" || !value.trim() || isAbsolute(value))
            throw new Error(`${path}: invalid ${fieldPath}`);
          try {
            if (!readFileSync(join(root, value), "utf8").trim())
              throw new Error("empty prompt");
          } catch {
            throw new Error(`${path}: invalid ${fieldPath}`);
          }
        }
        if (field === "efforts") {
          if (!isObject(value))
            throw new Error(`${path}: invalid ${fieldPath}`);
          for (const [provider, effort] of Object.entries(value)) {
            if (
              !providers.includes(provider as Provider) ||
              !(efforts[provider as Provider] as readonly unknown[]).includes(
                effort,
              )
            )
              throw new Error(
                `${path}: invalid ${fieldPath}.${provider}; ${providers.includes(provider as Provider) ? `use one of ${efforts[provider as Provider].join(", ")}` : "unknown provider"}`,
              );
          }
        }
        if (field === "models") {
          if (!isObject(value))
            throw new Error(`${path}: invalid ${fieldPath}`);
          for (const [provider, model] of Object.entries(value)) {
            const names: unknown[] = Array.isArray(model) ? model : [model];
            if (
              !providers.includes(provider as Provider) ||
              !names.length ||
              names.some((n) => typeof n !== "string" || !n.trim()) ||
              new Set(names).size !== names.length
            )
              throw new Error(
                `${path}: invalid ${fieldPath}.${provider}${Array.isArray(model) ? "; use a nonempty list of distinct model names" : ""}`,
              );
          }
        }
      }
    }
  }
}

// Refuses invalid values in the merged config; fills in the empty commands and the local repository.
export function validateConfig(
  path: string,
  project: any,
  config: Config,
  options: { checkSkillNames?: boolean },
): void {
  if (project.issues === undefined && config.forge === "none")
    config.issues = "files";
  if (!["github", "gitlab", "none"].includes(config.forge))
    throw new Error(`${path}: invalid forge`);
  if (
    !Array.isArray(config.loops) ||
    config.loops.some((name) => !loopNames.includes(name as never))
  )
    throw new Error(
      `${path}: invalid loops; valid loops are ${loopNames.join(", ")}`,
    );
  if (!["forge", "files"].includes(config.issues))
    throw new Error(`${path}: invalid issues`);
  if (!["request", "hold", "push"].includes(config.landing))
    throw new Error(`${path}: invalid landing`);
  if (
    config.mergeMethod !== undefined &&
    !["merge", "squash", "rebase"].includes(config.mergeMethod)
  )
    throw new Error(`${path}: invalid mergeMethod`);
  if (typeof config.adultLabel !== "string")
    throw new Error(`${path}: invalid adultLabel`);
  if (typeof config.readSessions !== "boolean")
    throw new Error(`${path}: invalid readSessions`);
  if (
    config.forge !== "none" &&
    !(
      typeof config.landingPollSeconds === "number" &&
      config.landingPollSeconds >= 30
    )
  )
    throw new Error(
      `${path}: landingPollSeconds must be a number, at least 30`,
    );
  if (
    !Number.isInteger(config.maxParallelIssues) ||
    config.maxParallelIssues < 1
  )
    throw new Error(
      `${path}: maxParallelIssues must be a whole number, at least 1`,
    );
  for (const key of ["issueCap", "adultIssueCap"] as const) {
    const { count, per } = config[key] as Partial<Config["issueCap"]>;
    if (
      !Number.isInteger(count) ||
      count! < 0 ||
      !["day", "hour", "run"].includes(per as string)
    )
      throw new Error(
        `${path}: ${key} needs a count (a whole number, 0 or more) and per of day, hour or run`,
      );
  }
  for (const key of ["openIssueLimit", "adultOpenLimit"] as const)
    if (!Number.isInteger(config[key]) || config[key] < 0)
      throw new Error(`${path}: ${key} must be a whole number, 0 or more`);
  if (!Number.isInteger(config.maxFailedStages) || config.maxFailedStages < 1)
    throw new Error(
      `${path}: maxFailedStages must be a whole number, at least 1`,
    );
  for (const name of [
    "commandTimeoutMinutes",
    "stageTimeoutMinutes",
    "landingTimeoutMinutes",
  ] as const)
    if (!Number.isInteger(config[name]) || config[name] < 1)
      throw new Error(`${path}: ${name} must be a whole number, at least 1`);
  const refused = refusal(config);
  if (refused) throw new Error(`${path}: ${refused}`);
  if (
    !Array.isArray(config.providers) ||
    !config.providers.length ||
    config.providers.some((name) => !providers.includes(name)) ||
    new Set(config.providers).size !== config.providers.length
  )
    throw new Error(`${path}: invalid providers`);
  if (
    typeof config.ranking !== "string" ||
    !config.ranking.trim() ||
    isAbsolute(config.ranking)
  )
    throw new Error(`${path}: invalid ranking`);
  if (
    !Array.isArray(config.sleepConditions) ||
    config.sleepConditions.some(
      (name) => typeof name !== "string" || !name.trim() || isAbsolute(name),
    )
  )
    throw new Error(`${path}: invalid sleepConditions`);
  if (project.sleepAt !== undefined) {
    if (
      !project.sleepAt ||
      typeof project.sleepAt !== "object" ||
      Array.isArray(project.sleepAt)
    )
      throw new Error(`${path}: invalid sleepAt`);
    for (const [provider, thresholds] of Object.entries(project.sleepAt)) {
      if (
        !providers.includes(provider as Provider) ||
        !thresholds ||
        typeof thresholds !== "object" ||
        Array.isArray(thresholds)
      )
        throw new Error(`${path}: invalid sleepAt provider ${provider}`);
      for (const [name, value] of Object.entries(thresholds)) {
        if (
          !["fiveHour", "weekly"].includes(name) ||
          typeof value !== "number" ||
          !Number.isFinite(value) ||
          value < 0 ||
          value > 100
        )
          throw new Error(
            `${path}: invalid sleepAt threshold ${provider}.${name}`,
          );
      }
    }
  }
  if (config.forge === "none") {
    if (project.repository !== undefined)
      throw new Error(`${path}: repository is only used with a forge`);
    config.repository = "local";
  } else if (
    typeof config.repository !== "string" ||
    !(
      config.forge === "gitlab"
        ? /^[\w.-]+(?:\/[\w.-]+)+$/
        : /^[\w.-]+\/[\w.-]+$/
    ).test(config.repository)
  ) {
    throw new Error(
      `${path}: repository must be ${config.forge === "gitlab" ? "group/project (possibly nested)" : "owner/name"}`,
    );
  }
  if (config.liveTest !== undefined && typeof config.liveTest !== "string") {
    throw new Error(`${path}: "liveTest" must be a shell command`);
  }
  config.format ??= "";
  if (typeof config.format !== "string") {
    throw new Error(
      `${path}: "format" must be a shell command that formats the project (e.g. "npm run format")`,
    );
  }
  config.install ??= "";
  if (typeof config.install !== "string") {
    throw new Error(
      `${path}: "install" must be a shell command that installs dependencies (e.g. "npm ci")`,
    );
  }
  const skills = options.checkSkillNames === false ? undefined : indexSkills();
  for (const [role, { skills: names }] of Object.entries(config.roles)) {
    if (
      !Array.isArray(names) ||
      names.some((name) => typeof name !== "string")
    ) {
      throw new Error(
        `${path}: roles.${role}.skills must be an array of names`,
      );
    }
    for (const name of names) {
      if (skills && !skills.has(name))
        throw new Error(
          `${path}: roles.${role}.skills: "${name}" is not in vendor/skills; add it to vendor/skills.json and re-run scripts/vendor-skills.sh`,
        );
    }
  }
}
