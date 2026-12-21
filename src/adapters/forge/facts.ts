// Owns the facts each forge kind states about itself: whether it is local, its CLI, its token variables and git user, its probe host and what only GitHub offers. Leaves the forge calls to each forge's file.
import { spawnSync } from "node:child_process";

export type ForgeKind = "github" | "gitlab" | "none";

export interface ForgeFacts {
  // NoneForge: landing is a local fast-forward, with no network and no request.
  local: boolean;
  // Private security advisories can be filed here.
  advisories: boolean;
  // The token's login is read and checked for the Actions bot as the first author.
  tokenLogin: boolean;
  // The forge's own rate limit can be read with its CLI.
  rateLimitApi: boolean;
  // The run keeps a shared account budget for the forge's calls.
  accountBudget: boolean;
  // The forge CLI that runs its calls; empty when there is none.
  cli: string;
  // Environment variables that can hold the token, in the order they are read.
  tokenVariables: string[];
  // The user name a git credential helper sends with the token.
  tokenUser: string;
  // The host a connectivity probe checks for this forge; empty for none, which has no host.
  probeHost(): string;
}

export const forgeFacts: Record<ForgeKind, ForgeFacts> = {
  github: {
    local: false,
    advisories: true,
    tokenLogin: true,
    rateLimitApi: true,
    accountBudget: true,
    cli: "gh",
    tokenVariables: ["GH_TOKEN", "GITHUB_TOKEN"],
    tokenUser: "x-access-token",
    probeHost: () => "github.com",
  },
  gitlab: {
    local: false,
    advisories: false,
    tokenLogin: false,
    rateLimitApi: false,
    accountBudget: false,
    cli: "glab",
    tokenVariables: ["GITLAB_TOKEN"],
    tokenUser: "oauth2",
    probeHost: () =>
      spawnSync("glab", ["config", "get", "host"], {
        encoding: "utf8",
      }).stdout?.trim() || "gitlab.com",
  },
  none: {
    local: true,
    advisories: false,
    tokenLogin: false,
    rateLimitApi: false,
    accountBudget: false,
    cli: "",
    tokenVariables: [],
    tokenUser: "",
    probeHost: () => "",
  },
};

// Every variable that can hold a forge token, in forge order.
export const forgeTokenNames = (): string[] =>
  Object.values(forgeFacts).flatMap((facts) => facts.tokenVariables);
