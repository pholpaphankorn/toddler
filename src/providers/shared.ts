import { join } from "node:path";
import { indexSkills } from "../skills.ts";
export function skillPaths(names: string[], index = indexSkills()): string[] {
  return names.map((name) => {
    const folder = index.get(name);
    if (!folder) throw new Error(`Skill "${name}" is not in vendor/skills`);
    return join(folder, "SKILL.md");
  });
}
import type * as SandcastleModule from "@ai-hero/sandcastle";
import type { AgentProvider } from "@ai-hero/sandcastle";
export type AgentSandcastle = Pick<
  typeof SandcastleModule,
  "codex" | "claudeCode"
>;
export interface AgentRequest {
  sandcastle: AgentSandcastle;
  model: string;
  effort?: string;
}
// What a stage needs to run one provider's agent in a sandbox.
export interface BuiltAgent {
  // Runs after the skill links; empty when the provider needs no login file.
  setupCommand: string;
  setupStdin?: string;
  // Already wrapped with the private-home fixes.
  agent: AgentProvider;
}
export interface LimitSignal {
  type?: string;
  resetsAt?: number;
}
