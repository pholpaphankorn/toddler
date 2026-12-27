// Owns the default settings and the effort table; leaves the config types, loading and refusals to other config files.
import type { Efforts, IssueCap, Provider, Role } from "./index.ts";

export const providers: Provider[] = ["codex", "claude"];
// Reasoning effort each provider CLI accepts.
export const efforts = {
  codex: ["low", "medium", "high", "xhigh"],
  claude: ["low", "medium", "high", "xhigh", "max"],
} as const;

export const defaults = {
  providers: [...providers],
  ranking: "balanced" as string,
  sleepConditions: [] as string[],
  remote: "origin",
  forge: "github" as "github" | "gitlab" | "none",
  issues: "forge" as "forge" | "files",
  landing: "request" as "request" | "hold" | "push",
  // The loops a run holds when `--loop` names none.
  loops: ["implement-review"] as string[],
  issueLabel: "toddler",
  parallelLabel: "parallel-safe",
  maxParallelIssues: 10,
  blockedLabels: ["blocked", "on-hold"],
  adultLabel: "adult",
  // Whether toddler may read the timestamps of this repository's Claude Code and Codex sessions to time adult issues; setup asks once.
  readSessions: false,
  sleepAt: {
    codex: { fiveHour: 5, weekly: 10 },
    claude: { fiveHour: 5, weekly: 10 },
  } as Record<Provider, { fiveHour: number; weekly: number }>,
  pollIntervalMs: 120_000,
  quotaReadGapMs: 120_000,
  quotaTimeoutMs: 12_000,
  maxReviewRounds: 10,
  maxMergeFixRounds: 10,
  maxFailedStages: 6,
  commandTimeoutMinutes: 60,
  stageTimeoutMinutes: 180,
  landingPollSeconds: 120,
  landingTimeoutMinutes: 180,
  // Per role: new toddler issues allowed in a window, and open toddler issues after which it files nothing new.
  issueCap: { count: 10, per: "day" } as IssueCap,
  openIssueLimit: 10,
  // The same for the role's adult issues, which use only these two limits.
  adultIssueCap: { count: 2, per: "day" } as IssueCap,
  adultOpenLimit: 3,
  // Path patterns (globs); an undecided finding on one of them goes to a person first.
  askPaths: [] as string[],
  // Path patterns whose change starts a security review session.
  securityPaths: [] as string[],
  roles: {
    implementation: {
      skills: ["tdd", "diagnosing-bugs", "codebase-design", "ponytail"],
      models: { codex: "gpt-6.1-terra", claude: "claude-sonnet-5-5" },
      efforts: { codex: "medium", claude: "medium" } as Efforts,
    },
    review: {
      skills: ["code-review", "ponytail-review", "codebase-design"],
      models: { codex: "gpt-6.2-sol", claude: "claude-opus-5-5" },
      efforts: { codex: "medium", claude: "medium" } as Efforts,
    },
    testing: {
      skills: ["exploratory-testing", "bug-report", "diagnosing-bugs", "tdd"],
      models: { codex: "gpt-6.2-sol", claude: "claude-opus-5-5" },
      efforts: { codex: "medium", claude: "medium" } as Efforts,
    },
    planning: {
      skills: ["issue-planning", "dependency-assessment", "issue-validation"],
      models: { codex: "gpt-6.2-sol", claude: "claude-opus-5-5" },
      efforts: { codex: "medium", claude: "medium" } as Efforts,
    },
    security: {
      skills: [
        "threat-model",
        "security-triage",
        "fp-check",
        "differential-review",
        "supply-chain-risk-auditor",
      ],
      models: { codex: "gpt-6.2-sol", claude: "claude-opus-5-5" },
      efforts: { codex: "medium", claude: "medium" } as Efforts,
    },
    refactoring: {
      skills: [
        "codebase-design",
        "to-tickets",
        "ponytail",
        "improve-codebase-architecture",
      ],
      models: { codex: "gpt-6.2-sol", claude: "claude-opus-5-5" },
      efforts: { codex: "medium", claude: "medium" } as Efforts,
    },
  } satisfies Record<
    Role,
    { skills: string[]; models: Record<Provider, string>; efforts: Efforts }
  >,
};
