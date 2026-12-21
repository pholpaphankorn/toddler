// Owns `toddler skill`: printing a bundled skill. Leaves finding skills to utils/skills.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { indexSkills } from "../../infrastructure/utils/index.ts";

export function skill(name: string | undefined) {
  const index = indexSkills();
  const folder = index.get(name ?? "");
  if (!folder) {
    console.error(`Bundled skills: ${[...index.keys()].sort().join(", ")}`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(readFileSync(join(folder, "SKILL.md"), "utf8"));
}
