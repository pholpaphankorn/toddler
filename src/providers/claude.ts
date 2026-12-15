import { loginMode } from "../machine.ts";
import { validateUsage, type Reading, type Window } from "../quota.ts";
import type { Defaults, Efforts } from "../config/index.ts";
import { command, adapter } from "../process.ts";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { privateHomeAgent } from "../sandbox/agent.ts";
import {
  LoginError,
  ScopeError,
  type StreamLimit,
  rateLimited,
  skillPaths,
  type AgentRequest,
  type BuiltAgent,
} from "./shared.ts";
import type { LimitSignal } from "./adapter.ts";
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
export function claudeStreamLimit(line: string): StreamLimit | undefined {
  let event: any;
  try {
    event = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (event?.type !== "rate_limit_event") return undefined;
  const info = event.rate_limit_info;
  if (
    typeof info?.rateLimitType !== "string" ||
    typeof info.utilization !== "number" ||
    !Number.isFinite(info.utilization)
  )
    return undefined;
  return {
    type: info.rateLimitType,
    utilization: Math.min(100, Math.max(0, info.utilization * 100)),
    resetsAt: Number.isFinite(info.resetsAt) ? info.resetsAt : null,
  };
}
// The windows the usage endpoint gives, from the latest stream event of each limit type.
export function claudeStreamReading(
  limits: StreamLimit[],
  now = Date.now(),
): Reading {
  let fiveHour: Window | null = null,
    weekly: Window | null = null;
  const weeklyByModel: Record<string, Window> = {};
  for (const limit of limits) {
    const window = {
      remainingPercent: 100 - limit.utilization,
      resetsAt: limit.resetsAt,
    };
    const bucket = /^seven_day_(?!overage)(\w+)$/.exec(limit.type)?.[1];
    if (limit.type === "five_hour") fiveHour = window;
    else if (limit.type === "seven_day") weekly = window;
    else if (bucket)
      weeklyByModel[bucket[0].toUpperCase() + bucket.slice(1)] = window;
  }
  return validateUsage(
    { observedAt: now, allowed: null, fiveHour, weekly, weeklyByModel },
    now,
  );
}
const missingToken =
  "Claude server login needs a setup token in CLAUDE_CODE_OAUTH_TOKEN or in the file named by CLAUDE_CODE_OAUTH_TOKEN_FILE";
// The operator's setup token; toddler never stores or renews it. The file wins when both are set.
export async function serverClaudeToken(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const file = env.CLAUDE_CODE_OAUTH_TOKEN_FILE;
  let token: string | undefined;
  if (file) {
    let info;
    try {
      info = await stat(file);
    } catch {
      throw new Error(`${missingToken}; ${file} cannot be read`);
    }
    if (info.mode & 0o077)
      throw new Error(
        `${file} (CLAUDE_CODE_OAUTH_TOKEN_FILE) is readable by group or others; run chmod 600 on it`,
      );
    token = (await readFile(file, "utf8")).trim();
  } else token = env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  if (!token) throw new Error(missingToken);
  return token;
}
export async function claudeToken(): Promise<string> {
  if (loginMode() === "server") return serverClaudeToken();
  const native = await nativeClaudeToken();
  if (native) return native;
  throw new Error("Claude subscription login unavailable; run toddler setup");
}
interface ClaudeCredentials {
  accessToken?: string;
  expiresAt?: number;
}
// Where the login is read from, for doctor; never the login itself.
export const claudeLoginSource = () =>
  loginMode() === "server"
    ? "environment token (cannot read quota until a stage has run)"
    : process.platform === "darwin" && !process.env.CLAUDE_CONFIG_DIR
      ? "host Keychain"
      : "host credentials file";
const readKeychain = () =>
  command(
    "/usr/bin/security",
    ["find-generic-password", "-s", "Claude Code-credentials", "-w"],
    { timeout: 5_000 },
  );
// A set CLAUDE_CONFIG_DIR names its own login (a smoke run, a second account): the Keychain holds the default one, so it is not read.
export async function claudeCredentials(
  keychain: () => Promise<string> = readKeychain,
): Promise<ClaudeCredentials | undefined> {
  // Server logins come from other sources, not the host's Keychain or ~/.claude.
  if (loginMode() === "server") return undefined;
  if (!process.env.CLAUDE_CONFIG_DIR) {
    try {
      const found = JSON.parse(await keychain()).claudeAiOauth;
      if (found?.accessToken) return found;
    } catch {}
  }
  try {
    const root = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
    const found = JSON.parse(
      await readFile(join(root, ".credentials.json"), "utf8"),
    ).claudeAiOauth;
    if (found?.accessToken) return found;
  } catch {}
  return undefined;
}
async function nativeClaudeToken(): Promise<string | undefined> {
  return (await claudeCredentials())?.accessToken;
}
// `claude auth status` leaves an expired access token as it is (Claude Code 2.1.336);
// only a real request makes the CLI renew it. Run in an empty folder, so no project
// file is read, on the smallest model with no tools: a few tokens per renewal.
async function claudeRequest(): Promise<unknown> {
  const folder = await mkdtemp(join(tmpdir(), "toddler-renew-"));
  try {
    return await command(
      "claude",
      [
        "-p",
        "Reply with OK.",
        "--model",
        "claude-haiku-5-5",
        "--tools",
        "",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--disable-slash-commands",
      ],
      { cwd: folder, timeout: 120_000 },
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
// A host `claude` call refreshes the stored login; the renewal counts only if the Keychain expiry moved later.
export async function claudeRenew(
  expiresAt: () => Promise<number | undefined> = async () =>
    (await claudeCredentials())?.expiresAt,
  touch: (expired: boolean) => Promise<unknown> = (expired) =>
    expired
      ? claudeRequest()
      : command("claude", ["auth", "status"], { timeout: 30_000 }),
): Promise<boolean> {
  const before = await expiresAt();
  try {
    await touch(before !== undefined && before <= Date.now());
  } catch {}
  const after = await expiresAt();
  return after !== undefined && (before === undefined || after > before);
}
// Milliseconds the stored login has left, or undefined when unknown.
export async function claudeLoginLeft(): Promise<number | undefined> {
  const at = (await claudeCredentials())?.expiresAt;
  return at === undefined ? undefined : at - Date.now();
}
async function claudeUsageToken(
  hostLogin: () => Promise<string>,
): Promise<string> {
  if (process.env.CLAUDE_USAGE_TOKEN_COMMAND) {
    const token = (
      await adapter(process.env.CLAUDE_USAGE_TOKEN_COMMAND, 10_000)
    ).trim();
    if (/^sk-ant-[A-Za-z0-9_-]+$/.test(token)) return token;
    throw new Error("CLAUDE_USAGE_TOKEN_COMMAND did not return an OAuth token");
  }
  return hostLogin();
}
// Compared, never stored: the refused login is remembered by this digest only.
const fingerprint = (token: string) =>
  createHash("sha256").update(token).digest("hex");

const tokenFile = '"$HOME/.toddler-claude-token"';
export const claudeAdapter = (
  readLogin: () => Promise<string> = claudeToken,
  // Host login check: throws when `claude` is not signed in.
  checkLogin: () => Promise<unknown> = () =>
    command("claude", ["auth", "status"], { timeout: 30_000 }),
  renewLogin: (minLeftMs?: number) => Promise<boolean> = () => claudeRenew(),
  loginLeft: () => Promise<number | undefined> = claudeLoginLeft,
  // The host login a usage read refused with HTTP 401, as its fingerprint.
  refused: { login?: string } = {},
) => ({
  async readUsage(config: Defaults): Promise<Reading> {
    const token = await claudeUsageToken(readLogin);
    const response = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
      },
      signal: AbortSignal.timeout(config.quotaTimeoutMs),
    });
    if (response.status === 403) {
      const body = await response.text().catch(() => "");
      if (/permission_error/.test(body))
        throw new ScopeError(
          "Claude login has no user:profile scope (a setup token)",
        );
      throw rateLimited(response);
    }
    if (response.status === 429) throw rateLimited(response);
    // A token from CLAUDE_USAGE_TOKEN_COMMAND is not the host login, so renewing that would not help.
    if (response.status === 401 && !process.env.CLAUDE_USAGE_TOKEN_COMMAND) {
      refused.login = fingerprint(token);
      throw new LoginError(
        "Claude usage query returned HTTP 401: the login expired or was revoked; using claude once on this computer renews an expired one, claude auth login signs in again",
      );
    }
    if (!response.ok)
      throw new Error(
        `Claude usage query returned HTTP ${response.status}; run claude auth login for user:profile scope, or configure CLAUDE_USAGE_COMMAND`,
      );
    return claudeUsage((await response.json()) as ClaudeUsage);
  },
  login: readLogin,
  async checkLogin(): Promise<void> {
    // A setup token is checked by its presence; the host's `claude` login is not used.
    if (loginMode() === "server") {
      await readLogin();
      return;
    }
    await checkLogin();
    // `claude auth status` calls a stored login signed in after its access token expired.
    const left = await this.loginLeft();
    if (left !== undefined && left <= 0 && !(await this.renewLogin()))
      throw new Error("login expired");
    // A revoked login with time left passes both checks above; only a renewal or a
    // new sign-in, which store another token, can lift a stop the usage endpoint caused.
    if (refused.login !== undefined) {
      if (fingerprint(await readLogin()) === refused.login)
        throw new Error("login refused");
      refused.login = undefined;
    }
  },
  // A setup token is never renewed by toddler; the operator supplies a new one.
  async renewLogin(minLeftMs?: number): Promise<boolean> {
    return loginMode() === "server" ? false : renewLogin(minLeftMs);
  },
  loginLeft,
  // Claude kills its shell commands on SIGTERM.
  stopSignal: "SIGTERM" as NodeJS.Signals,
  async buildAgent({
    sandcastle,
    model,
    effort,
  }: AgentRequest): Promise<BuiltAgent> {
    // Sandcastle writes an agent's env into its shell command as
    // `export NAME='value'`, which any process listing shows while the agent
    // runs. The token instead goes through the setup command's stdin into a
    // file in the private home, which the agent's shell reads and removes.
    const agent = sandcastle.claudeCode(model, {
      captureSessions: false,
      effort: effort as Efforts["claude"],
      env: {
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        // Commands the agent runs do not inherit the token.
        ...(loginMode() === "server"
          ? { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" }
          : {}),
      },
    });
    return {
      setupCommand: `cat > ${tokenFile}`,
      setupStdin: await readLogin(),
      // Claude defaults to /tmp on macOS even when TMPDIR is set; keep its
      // internal files inside Seatbelt's private temp directory.
      agent: privateHomeAgent(agent, {
        env: `export CLAUDE_CODE_TMPDIR="$TMPDIR"; export CLAUDE_CODE_OAUTH_TOKEN="$(cat ${tokenFile})"; rm -f ${tokenFile}; `,
      }),
    };
  },
  version: () => command("claude", ["--version"]),
  signIn: {
    command: "claude",
    status: ["auth", "status"],
    login: ["auth", "login"],
    // Server mode has no sign-in command: the fix is the operator's setup token.
    stopCommand: (): string | undefined =>
      loginMode() === "server"
        ? "set CLAUDE_CODE_OAUTH_TOKEN or CLAUDE_CODE_OAUTH_TOKEN_FILE"
        : undefined,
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
  streamQuota: true as boolean,
  streamLimit: claudeStreamLimit,
  loginSignal(line: string): boolean {
    let event: any;
    try {
      event = JSON.parse(line);
    } catch {
      return false;
    }
    return (
      event?.error === "authentication_failed" ||
      (event?.type === "result" && event.api_error_status === 401)
    );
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
});
