// Owns the types and helpers shared by providers: agent requests and skill paths. Leaves provider-specific calls to other files.
import { join } from "node:path";
import { indexSkills } from "../../infrastructure/utils/index.ts";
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

// A usage read answered 429: wait `retryAfterMs` (the Retry-After header, else 5 min) before reading again.
export class RateLimitedError extends Error {
  retryAfterMs: number;
  headers: string;
  constructor(retryAfterMs: number, headers: string) {
    super(`rate limited, retry in ${Math.round(retryAfterMs / 1000)} s`);
    this.retryAfterMs = retryAfterMs;
    this.headers = headers;
  }
}
// A usage read refused the stored login itself (HTTP 401): only a host renewal or a new sign-in helps.
export class LoginError extends Error {
  // How the provider's login sleep names its case, and whether it asks for a sign-in.
  stop?: { why: string; signIn: boolean };
}
// One window of a provider's own stream quota event (Claude Code 2.1.336 `rate_limit_event`, undocumented).
export interface StreamLimit {
  type: string;
  // Percent used, 0 to 100.
  utilization: number;
  // Unix seconds, or null when the event gave none.
  resetsAt: number | null;
}
// The usage endpoint refused the login's scope (a setup token has no user:profile): reads never work for it.
export class ScopeError extends Error {}
export const RATE_LIMIT_DEFAULT_MS = 300_000;
// Retry-After as seconds or an HTTP date; anything else gives the default.
export function rateLimited(response: Response, now = Date.now()) {
  const raw = response.headers.get("retry-after")?.trim();
  const seconds = raw ? Number(raw) : NaN;
  const date = raw ? Date.parse(raw) : NaN;
  const ms = Number.isFinite(seconds)
    ? seconds * 1000
    : Number.isFinite(date)
      ? date - now
      : RATE_LIMIT_DEFAULT_MS;
  return new RateLimitedError(
    Math.max(0, ms),
    [...response.headers]
      .filter(([name]) => /rate|retry|limit/i.test(name))
      .map(([name, value]) => `${name}: ${value}`)
      .join(", "),
  );
}
