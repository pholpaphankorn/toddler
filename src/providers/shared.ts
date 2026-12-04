import { join } from "node:path";
import { indexSkills } from "../skills.ts";
export function skillPaths(names: string[], index = indexSkills()): string[] {
  return names.map((name) => {
    const folder = index.get(name);
    if (!folder) throw new Error(`Skill "${name}" is not in vendor/skills`);
    return join(folder, "SKILL.md");
  });
}
export interface LimitSignal {
  type?: string;
  resetsAt?: number;
}
