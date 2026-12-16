// Owns the one table of valid forge, issues and landing combinations; config loading and doctor both read it, so a refusal reads the same in both.
import type { Config } from "./index.ts";

const needsForge = "issues: forge requires a forge other than none";
const pushNeedsForge = "landing: push requires a forge other than none";

// Every combination; a string is the message a refused one gets.
const table: [Config["forge"], Config["issues"], Config["landing"], string?][] =
  [
    ["github", "forge", "request"],
    ["github", "forge", "hold"],
    ["github", "forge", "push"],
    ["github", "files", "request"],
    ["github", "files", "hold"],
    ["github", "files", "push"],
    ["gitlab", "forge", "request"],
    ["gitlab", "forge", "hold"],
    ["gitlab", "forge", "push"],
    ["gitlab", "files", "request"],
    ["gitlab", "files", "hold"],
    ["gitlab", "files", "push"],
    ["none", "forge", "request", needsForge],
    ["none", "forge", "hold", needsForge],
    ["none", "forge", "push", `${needsForge}; ${pushNeedsForge}`],
    ["none", "files", "request"],
    ["none", "files", "hold"],
    ["none", "files", "push", pushNeedsForge],
  ];

// The message a refused combination gets, or undefined when it is valid.
export function refusal(
  config: Pick<Config, "forge" | "issues" | "landing">,
): string | undefined {
  return table.find(
    ([forge, issues, landing]) =>
      forge === config.forge &&
      issues === config.issues &&
      landing === config.landing,
  )?.[3];
}
