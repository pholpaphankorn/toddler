// Owns finding bundled skills, mounting their folders into a sandbox and linking them there. Leaves deciding which skills a role gets to other files.
import type { MountConfig } from "@ai-hero/sandcastle";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const bundledSkillsPath = fileURLToPath(
  new URL("../../../vendor/skills", import.meta.url),
);

// Skills toddler writes itself, one folder each, beside the vendored ones.
export const ownSkillsPath = fileURLToPath(
  new URL("../../../skills", import.meta.url),
);

/** Read-only mounts, at their host paths, for every folder the skill index reads. */
export function skillMounts(): MountConfig[] {
  // The links skillLinks makes point into these folders, and Seatbelt and
  // Bubblewrap refuse reads outside their system folders and mounts, so a
  // folder left out here leaves its skills linked but unreadable. A missing
  // folder is left out, since a mount of one stops the sandbox from starting.
  return [ownSkillsPath, bundledSkillsPath]
    .filter((folder) => existsSync(folder))
    .map((folder) => ({
      hostPath: folder,
      sandboxPath: folder,
      readonly: true,
    }));
}

/** Shell commands to expose only the selected bundled skills in the private home. */
export function skillLinks(names: string[], index = indexSkills()): string {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const commands = ['mkdir -p "$HOME/.claude/skills" "$HOME/.agents/skills"'];
  for (const name of names) {
    const folder = index.get(name);
    if (!folder || name === "." || name === ".." || name.includes("/"))
      throw new Error(`Invalid skill name: ${name}`);
    // -n: where the link already exists (these commands ran before in this
    // home), plain ln would follow it and write a link inside the skill
    // folder, which is toddler's own checkout; with -n it fails instead.
    for (const provider of [".claude", ".agents"]) {
      commands.push(
        `ln -sn ${quote(folder)} "$HOME/${provider}/skills/"${quote(name)}`,
      );
    }
  }
  return commands.join(" && ");
}
/** Resolve the declared skill name, falling back to its folder name. */
export function skillName(content: string, folderName: string): string {
  const frontmatter = content.match(
    /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\s*\r?\n|\s*$)/,
  )?.[1];
  // Only `name` is read; a full YAML parser would throw on common unquoted colons in other fields.
  const raw = /^name:[ \t]*(.*)$/m.exec(frontmatter ?? "")?.[1].trim() ?? "";
  return (
    (/^(["'])(.*)\1/.exec(raw)?.[2] ?? raw.replace(/\s+#.*$/, "")).trim() ||
    folderName
  );
}

/** Index skill names by their vendored folder. */
export function indexSkills(
  root: string = bundledSkillsPath,
): Map<string, string> {
  const index = new Map<string, string>();
  const add = (folder: string, fallback: string) => {
    const path = join(folder, "SKILL.md");
    if (!existsSync(path)) return;
    const name = skillName(readFileSync(path, "utf8"), fallback);
    if (index.has(name))
      throw new Error(
        `Duplicate skill name "${name}" in ${index.get(name)} and ${folder}`,
      );
    index.set(name, folder);
  };
  if (root === bundledSkillsPath && existsSync(ownSkillsPath))
    for (const skill of readdirSync(ownSkillsPath, { withFileTypes: true }))
      if (skill.isDirectory()) add(join(ownSkillsPath, skill.name), skill.name);
  if (!existsSync(root)) return index;
  for (const upstream of readdirSync(root, { withFileTypes: true })) {
    if (!upstream.isDirectory()) continue;
    for (const skill of readdirSync(join(root, upstream.name), {
      withFileTypes: true,
    }))
      if (skill.isDirectory())
        add(join(root, upstream.name, skill.name), skill.name);
  }
  return index;
}
