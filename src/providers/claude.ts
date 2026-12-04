import { validateUsage, type Reading, type Window } from "../quota.ts";
import type { Defaults } from "../config.ts";
import { command, adapter } from "../process.ts";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { skillPaths, type LimitSignal } from "./shared.ts";
interface ClaudeLimit {
  kind: string;
  percent?: number | null;
  utilization?: number | null;
  resets_at?: string | null;
  scope?: { model?: { display_name?: string }; surface?: unknown } | null;
}
export interface ClaudeUsage {
  limits?: ClaudeLimit[] | null;
}
export function claudeUsage(result: ClaudeUsage, now = Date.now()): Reading {
  if (!Array.isArray(result.limits))
    throw new Error("Claude did not return limits");
  let fiveHour: Window | null = null,
    weekly: Window | null = null;
  const weeklyByModel: Record<string, Window> = {};
  for (const row of result.limits) {
    if (row.scope?.surface) continue;
    if (
      row.kind !== "session" &&
      row.kind !== "weekly_all" &&
      !(row.kind === "weekly_scoped" && row.scope?.model?.display_name)
    )
      continue;
    const percent = row.percent ?? row.utilization;
    if (percent == null) continue;
    if (!Number.isFinite(percent))
      throw new Error("Invalid Claude usage percentage");
    const window = {
      remainingPercent: 100 - percent,
      resetsAt: row.resets_at == null ? null : Date.parse(row.resets_at) / 1000,
    };
    if (row.kind === "session") fiveHour = window;
    else if (row.kind === "weekly_all") weekly = window;
    else if (row.kind === "weekly_scoped" && row.scope?.model?.display_name)
      weeklyByModel[row.scope.model.display_name] = window;
  }
  if (!weekly) throw new Error("Claude did not return weekly usage");
  return validateUsage(
    { observedAt: now, allowed: null, fiveHour, weekly, weeklyByModel },
    now,
  );
}
export async function claudeToken(): Promise<string> {
  const native = await nativeClaudeToken();
  if (native) return native;
  throw new Error("Claude subscription login unavailable; run toddler setup");
}
async function nativeClaudeToken(): Promise<string | undefined> {
  try {
    const raw = await command(
      "/usr/bin/security",
      ["find-generic-password", "-s", "Claude Code-credentials", "-w"],
      { timeout: 5_000 },
    );
    const token = JSON.parse(raw).claudeAiOauth?.accessToken;
    if (token) return token;
  } catch {}
  try {
    const root = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
    const token = JSON.parse(
      await readFile(join(root, ".credentials.json"), "utf8"),
    ).claudeAiOauth?.accessToken;
    if (token) return token;
  } catch {}
  return undefined;
}
async function claudeUsageToken(): Promise<string> {
  if (process.env.CLAUDE_USAGE_TOKEN_COMMAND) {
    const token = (
      await adapter(process.env.CLAUDE_USAGE_TOKEN_COMMAND, 10_000)
    ).trim();
    if (/^sk-ant-[A-Za-z0-9_-]+$/.test(token)) return token;
    throw new Error("CLAUDE_USAGE_TOKEN_COMMAND did not return an OAuth token");
  }
  return claudeToken();
}

export const claude = {
  async readUsage(config: Defaults): Promise<Reading> {
    const token = await claudeUsageToken();
    const response = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
      },
      signal: AbortSignal.timeout(config.quotaTimeoutMs),
    });
    if (!response.ok)
      throw new Error(
        `Claude usage query returned HTTP ${response.status}; run claude auth login for user:profile scope, or configure CLAUDE_USAGE_COMMAND`,
      );
    return claudeUsage((await response.json()) as ClaudeUsage);
  },
  login: claudeToken,
  version: () => command("claude", ["--version"]),
  signIn: {
    command: "claude",
    status: ["auth", "status"],
    login: ["auth", "login"],
  },
  modelMatches: (label: string, model: string) =>
    !!label.trim() &&
    model.toLowerCase().includes(label.trim().split(/\s+/)[0].toLowerCase()),
  limitSignal(line: string, _now = Date.now()): LimitSignal | undefined {
    let event: any;
    try {
      event = JSON.parse(line);
    } catch {
      return undefined;
    }
    if (event?.api_error !== "usage_limit_reached") return undefined;
    const info = event.api_error_params?.rate_limit_info;
    return {
      type:
        typeof info?.rateLimitType === "string"
          ? info.rateLimitType
          : undefined,
      resetsAt: Number.isFinite(info?.resetsAt)
        ? info.resetsAt * 1000
        : undefined,
    };
  },
  limitModel(type: string | undefined, model: string): string | undefined {
    const bucket = /^seven_day_(?!overage)(\w+)$/.exec(type ?? "")?.[1];
    return bucket && model.toLowerCase().includes(bucket) ? model : undefined;
  },
  skillLoadLine(names: string[], index?: Map<string, string>): string {
    const paths = skillPaths(names, index);
    return paths.length
      ? `\nBefore doing anything else, read and follow these skill files: ${paths.join(", ")}\n`
      : "";
  },
  doctorChecks(_models: string[]): [string, () => Promise<string>][] {
    return [];
  },
  doctorNotes(models: string[]): string[] {
    return [
      "Claude pins: " +
        models.join(", ") +
        " (access is verified by Claude when a task starts).",
    ];
  },
};
