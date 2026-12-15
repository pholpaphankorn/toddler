import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { indexSkills } from "./skills.ts";
import { machineDir, settingsFile, sharedLimits } from "./machine.ts";

export type Provider = "codex" | "claude";
export type Role = "implementation" | "review";
export const providers: Provider[] = ["codex", "claude"];
// Reasoning effort each provider CLI accepts.
export const efforts = {
  codex: ["low", "medium", "high", "xhigh"],
  claude: ["low", "medium", "high", "xhigh", "max"],
} as const;
export type Efforts = {
  codex?: (typeof efforts.codex)[number];
  claude?: (typeof efforts.claude)[number];
};

export const defaults = {
  providers: [...providers],
  ranking: "balanced" as string,
  stopConditions: [] as string[],
  remote: "origin",
  forge: "github" as "github" | "gitlab" | "none",
  issues: "forge" as "forge" | "files",
  autoMerge: true,
  issueLabel: "toddler",
  parallelLabel: "parallel-safe",
  maxParallelIssues: 10,
  blockedLabels: ["blocked", "on-hold"],
  adultLabel: "adult",
  // Whether toddler may read the timestamps of this repository's Claude Code and Codex sessions to time adult issues; setup asks once.
  readSessions: false,
  stopAt: {
    codex: { fiveHour: 5, weekly: 10 },
    claude: { fiveHour: 5, weekly: 10 },
  } as Record<Provider, { fiveHour: number; weekly: number }>,
  pollIntervalMs: 120_000,
  quotaReadGapMs: 120_000,
  quotaTimeoutMs: 12_000,
  maxReviewRounds: 10,
  maxMergeFixRounds: 10,
  maxFailedStages: 6,
  commandTimeoutMinutes: 60,
  stageTimeoutMinutes: 180,
  landingPollSeconds: 120,
  landingTimeoutMinutes: 180,
  roles: {
    implementation: {
      skills: ["tdd", "diagnosing-bugs", "codebase-design", "ponytail"],
      models: { codex: "gpt-6.1-terra", claude: "claude-sonnet-5-5" },
      efforts: { codex: "medium", claude: "medium" } as Efforts,
    },
    review: {
      skills: ["code-review", "ponytail-review", "codebase-design"],
      models: { codex: "gpt-6.2-sol", claude: "claude-opus-5-5" },
      efforts: { codex: "medium", claude: "medium" } as Efforts,
    },
  } satisfies Record<
    Role,
    { skills: string[]; models: Record<Provider, string>; efforts: Efforts }
  >,
};
// A model name, or names in preference order: a stopped model hands its stages to the next.
export type ModelSetting = string | string[];
export type Defaults = Omit<typeof defaults, "roles"> & {
  roles: Record<
    Role,
    {
      skills: string[];
      models: Record<Provider, ModelSetting>;
      efforts: Efforts;
      prompt?: string;
    }
  >;
};
export interface Config extends Defaults {
  /** GitHub owner/name whose issues are worked. */
  repository: string;
  /** Shell command run inside the sandbox worktree; must exit 0 before a stage is accepted. Empty: no check. */
  verify: string;
  /** Shell command run in each new sandbox before the agent starts (e.g. "npm ci"); must exit 0. Empty: nothing installed. */
  install: string;
  /** Shell command run in the sandbox after each implementation stage (e.g. "npm run format"); any changes it makes are committed before verify and review. Empty: not run. */
  format: string;
}

export function configPath(root: string): string {
  return join(root, ".sandcastle/config.json");
}

// Project settings in <root>/.sandcastle/config.json override the defaults above.
export function loadConfig(
  root: string,
  options: { checkSkillNames?: boolean } = {},
): Config {
  const path = configPath(root);
  if (!existsSync(path))
    throw new Error(
      "No .sandcastle/config.json in this project; run toddler init",
    );
  const project = JSON.parse(readFileSync(path, "utf8"));
  for (const key of sharedLimits)
    if (project[key] !== undefined)
      throw new Error(
        `${path}: ${key} is a limit shared by every project; set it in the machine settings file ${settingsFile(machineDir())}`,
      );
  const isObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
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
  const config: Config = {
    ...defaults,
    ...project,
    roles: Object.fromEntries(
      Object.entries(defaults.roles).map(([role, settings]) => [
        role,
        {
          ...settings,
          ...project.roles?.[role],
          models: { ...settings.models, ...project.roles?.[role]?.models },
          efforts: { ...settings.efforts, ...project.roles?.[role]?.efforts },
        },
      ]),
    ) as Config["roles"],
    stopAt: Object.fromEntries(
      providers.map((provider) => [
        provider,
        { ...defaults.stopAt[provider], ...project.stopAt?.[provider] },
      ]),
    ) as Defaults["stopAt"],
  };
  if (project.issues === undefined && config.forge === "none")
    config.issues = "files";
  if (!["github", "gitlab", "none"].includes(config.forge))
    throw new Error(`${path}: invalid forge`);
  if (!["forge", "files"].includes(config.issues))
    throw new Error(`${path}: invalid issues`);
  if (typeof config.autoMerge !== "boolean")
    throw new Error(`${path}: invalid autoMerge`);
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
  if (config.forge === "none" && config.issues === "forge")
    throw new Error(`${path}: issues: forge requires a forge other than none`);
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
    !Array.isArray(config.stopConditions) ||
    config.stopConditions.some(
      (name) => typeof name !== "string" || !name.trim() || isAbsolute(name),
    )
  )
    throw new Error(`${path}: invalid stopConditions`);
  if (project.stopAt !== undefined) {
    if (
      !project.stopAt ||
      typeof project.stopAt !== "object" ||
      Array.isArray(project.stopAt)
    )
      throw new Error(`${path}: invalid stopAt`);
    for (const [provider, thresholds] of Object.entries(project.stopAt)) {
      if (
        !providers.includes(provider as Provider) ||
        !thresholds ||
        typeof thresholds !== "object" ||
        Array.isArray(thresholds)
      )
        throw new Error(`${path}: invalid stopAt provider ${provider}`);
      for (const [name, value] of Object.entries(thresholds)) {
        if (
          !["fiveHour", "weekly"].includes(name) ||
          typeof value !== "number" ||
          !Number.isFinite(value) ||
          value < 0 ||
          value > 100
        )
          throw new Error(
            `${path}: invalid stopAt threshold ${provider}.${name}`,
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
  config.verify ??= "";
  if (typeof config.verify !== "string") {
    throw new Error(
      `${path}: "verify" must be a shell command that checks the project (e.g. "npm test")`,
    );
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
  return config;
}

export function modelList(setting: ModelSetting): string[] {
  return typeof setting === "string" ? [setting] : setting;
}

export function modelsForProvider(
  config: Pick<Config, "roles">,
  provider: Provider,
): string[] {
  return [
    ...new Set(
      Object.values(config.roles).flatMap((role) =>
        modelList(role.models[provider]),
      ),
    ),
  ];
}
