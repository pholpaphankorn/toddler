// Owns reading and merging the parent control rules from the committed project config and the machine-wide file; leaves enforcing them to the sandbox.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { machineDir } from "../machine.ts";

export type Rules = {
  internet?: "on" | "off";
  blockSites?: string[];
  allowSites?: string[];
  localhost?: boolean;
  keychain?: boolean;
};
type Source = "project" | "machine";
// The rules a run uses: the stricter of both files. `allowSites` keeps one list per file that set it; a host must be on each.
export type ParentControl = {
  internet: "on" | "off";
  blockSites: string[];
  allowSites: string[][];
  localhost: boolean;
  keychain: boolean;
  /** Files contributing each field; restrictive boolean defaults count when another file sets it. */
  from: Partial<Record<keyof Rules, Source[]>>;
};

export const machineRulesFile = (dir = machineDir()) =>
  join(dir, "parent-control.json");

const hostName =
  /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;

// Refuses a bad value, naming the file and field.
export function validateRules(file: string, rules: unknown): Rules {
  const bad = (field: string, why: string): never => {
    throw new Error(`${file}: invalid parentControl.${field}; ${why}`);
  };
  if (!rules || typeof rules !== "object" || Array.isArray(rules))
    throw new Error(`${file}: invalid parentControl; use an object`);
  const r = rules as Record<string, unknown>;
  const fields = [
    "internet",
    "blockSites",
    "allowSites",
    "localhost",
    "keychain",
  ];
  for (const key of Object.keys(r))
    if (!fields.includes(key)) bad(key, "unknown field");
  if (r.internet !== undefined && r.internet !== "on" && r.internet !== "off")
    bad("internet", 'use "on" or "off"');
  for (const key of ["blockSites", "allowSites"]) {
    const list = r[key];
    if (
      list !== undefined &&
      (!Array.isArray(list) ||
        list.some((h) => typeof h !== "string" || !hostName.test(h)))
    )
      bad(key, 'use a list of host names, each optionally starting "*."');
  }
  for (const key of ["localhost", "keychain"])
    if (r[key] !== undefined && typeof r[key] !== "boolean")
      bad(key, "use true or false");
  return r as Rules;
}

const git = (root: string, args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
const tries = (root: string, args: string[]) => {
  try {
    return git(root, args).trim();
  } catch {
    return undefined;
  }
};

// The branch a run is based on when no ref is given: the remote's default branch, else main or master. Undefined when there is no repository, no commit yet, or no base can be found (the caller refuses only if rules could apply).
function baseRef(
  root: string,
  local = false,
  remoteName = "origin",
): string | undefined {
  if (tries(root, ["rev-parse", "--git-dir"]) === undefined) return undefined;
  if (tries(root, ["rev-parse", "--verify", "-q", "HEAD"]) === undefined)
    return undefined;
  // With no forge the run's base is the checked-out branch.
  if (local) return tries(root, ["branch", "--show-current"]) || undefined;
  const remote = tries(root, [
    "symbolic-ref",
    "--short",
    `refs/remotes/${remoteName}/HEAD`,
  ]);
  if (remote) return remote;
  for (const name of ["main", "master"])
    if (tries(root, ["rev-parse", "--verify", "-q", `refs/heads/${name}`]))
      return name;
  return undefined;
}

const noBase =
  "Cannot find the base branch to read parentControl from; run 'git remote set-head <remote> -a' to set the remote's HEAD, or name it main or master";

// The project's key as committed at `ref`; undefined when there is no config or key at that commit. Any other git failure is refused.
function committedProject(root: string, ref: string): unknown {
  let text: string;
  try {
    text = git(root, ["show", `${ref}:.sandcastle/config.json`]);
  } catch (e) {
    const why = String((e as { stderr?: unknown }).stderr ?? e).trim();
    if (/does not exist in|exists on disk, but not in/.test(why))
      return undefined;
    throw new Error(`Cannot read parentControl from ${ref}: ${why}`);
  }
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text).parentControl;
  } catch (e) {
    throw new Error(`${ref}:.sandcastle/config.json: ${(e as Error).message}`);
  }
}

// Reads the project's rules from the commit `ref` (the base branch by default, never the worktree's files) and the machine-wide file, and merges them; undefined when neither sets a key.
export function resolveParentControl(
  root: string,
  options: {
    ref?: string;
    dir?: string;
    local?: boolean;
    remote?: string;
  } = {},
): ParentControl | undefined {
  const found: [Source, Rules][] = [];
  const machineFile = machineRulesFile(options.dir);
  const ref = options.ref ?? baseRef(root, options.local, options.remote);
  // With no base to read, rules apply only if the machine file exists or HEAD's config has a key.
  if (
    !ref &&
    tries(root, ["rev-parse", "--verify", "-q", "HEAD"]) &&
    (existsSync(machineFile) || committedProject(root, "HEAD") !== undefined)
  )
    throw new Error(noBase);
  const project = ref ? committedProject(root, ref) : undefined;
  if (project !== undefined)
    found.push([
      "project",
      validateRules(join(root, ".sandcastle/config.json"), project),
    ]);
  if (existsSync(machineFile)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(machineFile, "utf8"));
    } catch (e) {
      throw new Error(`${machineFile}: ${(e as Error).message}`);
    }
    found.push(["machine", validateRules(machineFile, parsed)]);
  }
  if (!found.length) return undefined;
  const from: ParentControl["from"] = {};
  for (const [source, rules] of found)
    for (const key of Object.keys(rules) as (keyof Rules)[])
      (from[key] ??= []).push(source);
  if (found.some(([, rules]) => rules.internet === "off"))
    from.internet = found
      .filter(([, rules]) => rules.internet === "off")
      .map(([source]) => source);
  for (const key of ["localhost", "keychain"] as const)
    if (from[key] && found.some(([, rules]) => rules[key] !== true))
      from[key] = found
        .filter(([, rules]) => rules[key] !== true)
        .map(([source]) => source);
  return {
    internet: found.some(([, r]) => r.internet === "off") ? "off" : "on",
    blockSites: [...new Set(found.flatMap(([, r]) => r.blockSites ?? []))],
    allowSites: found.flatMap(([, r]) => (r.allowSites ? [r.allowSites] : [])),
    // A file with the key leaves these false unless it says true.
    localhost: found.every(([, r]) => r.localhost === true),
    keychain: found.every(([, r]) => r.keychain === true),
    from,
  };
}
