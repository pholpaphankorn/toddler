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
  /** Which files set each field, for doctor. */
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

// The project's key as committed at `ref`; undefined when there is no repository, commit, config or key.
function committedProject(root: string, ref: string): unknown {
  let text: string;
  try {
    text = execFileSync("git", ["show", `${ref}:.sandcastle/config.json`], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
  return text.trim() ? JSON.parse(text).parentControl : undefined;
}

// Reads the project's rules from the commit `ref` (HEAD of the base branch's checkout by default, never the worktree's files) and the machine-wide file, and merges them; undefined when neither sets a key.
export function resolveParentControl(
  root: string,
  options: { ref?: string; dir?: string } = {},
): ParentControl | undefined {
  const found: [Source, Rules][] = [];
  const project = committedProject(root, options.ref ?? "HEAD");
  if (project !== undefined)
    found.push([
      "project",
      validateRules(join(root, ".sandcastle/config.json"), project),
    ]);
  const machineFile = machineRulesFile(options.dir);
  if (existsSync(machineFile))
    found.push([
      "machine",
      validateRules(machineFile, JSON.parse(readFileSync(machineFile, "utf8"))),
    ]);
  if (!found.length) return undefined;
  const from: ParentControl["from"] = {};
  for (const [source, rules] of found)
    for (const key of Object.keys(rules) as (keyof Rules)[])
      (from[key] ??= []).push(source);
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
