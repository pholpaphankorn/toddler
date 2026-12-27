// Owns the config types, loading the project config and the model lists; leaves the defaults and the refusals to other config files.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defaults, efforts, providers } from "./defaults.ts";
import { validateConfig, validateProject } from "./validate.ts";
import { resolveParentControl, type ParentControl } from "./parent-control.ts";

export { defaults, efforts, providers };
export { refusal } from "./combinations.ts";
export { machineRulesFile, resolveParentControl } from "./parent-control.ts";
export type { ParentControl } from "./parent-control.ts";
export async function rulesForBase(
  base: () => Promise<{ branch: string; ref: string }>,
  readRules: (ref: string) => ParentControl | undefined,
) {
  const resolved = await base();
  return { ...resolved, rules: readRules(resolved.ref) };
}
export type Provider = "codex" | "claude";
// A count of new issues allowed in a window: a local `day`, a rolling `hour`, or one toddler `run`.
export type IssueCap = { count: number; per: "day" | "hour" | "run" };
export type Role =
  | "implementation"
  | "review"
  | "testing"
  | "planning"
  | "security"
  | "refactoring";
export type Efforts = {
  codex?: (typeof efforts.codex)[number];
  claude?: (typeof efforts.claude)[number];
};

// A model name, or names in preference order: a sleeping model hands its stages to the next.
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
  /** How an approved issue is merged: for `request` the forge's merge call, for `push` how toddler rebuilds the branch on the base. Absent: the forge's default, or the branch as it is. No effect on `hold`. */
  mergeMethod?: "merge" | "squash" | "rebase";
  /** Shell command run inside the sandbox worktree; must exit 0 before a stage is accepted. Empty: no check. */
  verify: string;
  /** Host command run against the landed commit before a testing session. */
  liveTest?: string;
  /** Shell command run in each new sandbox before the agent starts (e.g. "npm ci"); must exit 0. Empty: nothing installed. */
  install: string;
  /** Shell command run in the sandbox after each implementation stage (e.g. "npm run format"); any changes it makes are committed before verify and review. Empty: not run. */
  format: string;
  /** What agents may reach: the stricter of the committed project key and the machine-wide file. Absent: no rules. */
  parentControl?: ParentControl;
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
  validateProject(root, path, project);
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
    issueCap: { ...defaults.issueCap, ...project.issueCap },
    adultIssueCap: { ...defaults.adultIssueCap, ...project.adultIssueCap },
    sleepAt: Object.fromEntries(
      providers.map((provider) => [
        provider,
        { ...defaults.sleepAt[provider], ...project.sleepAt?.[provider] },
      ]),
    ) as Defaults["sleepAt"],
  };
  // The old autoMerge reads as a landing value.
  if (project.autoMerge !== undefined)
    config.landing = project.autoMerge ? "request" : "hold";
  delete (config as { autoMerge?: unknown }).autoMerge;
  validateConfig(path, project, config, options);
  // Rules come from committed state, so the working copy's key is ignored.
  delete (config as { parentControl?: unknown }).parentControl;
  config.parentControl = resolveParentControl(root, {
    local: config.forge === "none",
    remote: config.remote,
  });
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
export * from "./loops.ts";
