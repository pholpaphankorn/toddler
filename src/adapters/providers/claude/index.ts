// Owns the Claude provider adapter; leaves login and usage parsing to sibling files.
export { claudeCredentials, claudeLoginSource } from "./login.ts";
export { claudeStreamReading } from "./usage.ts";
import { loginMode } from "../../../infrastructure/utils/index.ts";
import {
  joinPrompts,
  prompt,
  type Prompt,
  type Reading,
} from "../../../infrastructure/utils/index.ts";
import type { Defaults, Efforts } from "../../../domain/config/index.ts";
import { command, adapter } from "../../../infrastructure/utils/index.ts";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { privateHomeAgent } from "../../../infrastructure/sandbox/index.ts";
import {
  LoginError,
  ScopeError,
  rateLimited,
  skillPaths,
  type AgentRequest,
  type BuiltAgent,
} from "../shared.ts";
import type { LimitSignal, ProviderAdapter } from "../adapter.ts";
import { claudeUsage, claudeStreamLimit, type ClaudeUsage } from "./usage.ts";
import {
  claudeToken,
  claudeRenew,
  claudeLoginLeft,
  claudeCredentials,
  claudeStopCase,
  claudeLoginEndWarning,
  claudeSetupTokenNote,
  type ClaudeCredentials,
} from "./login.ts";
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
  // Stored login dates; only dates are read from it.
  readCredentials: () => Promise<ClaudeCredentials | undefined> = () =>
    claudeCredentials(),
): ProviderAdapter => ({
  label: "Claude",
  // Claude has no read-only session the planning agent can use, so the planning agent never runs on it.
  readOnly: false,
  // Claude's scoring would run project hooks before its tool restrictions take effect, so scoring is refused.
  readOnlyScoring: false,
  readOnlyFlags: {
    bypass: "--dangerously-skip-permissions",
    readOnly: "--tools= ",
  },
  // Claude renews nothing it cannot: a failed renewal lets its stage start with the stored login.
  failedRenewalStops: false,
  loginNeedMs: () => 2 * 3_600_000,
  timingFeature: 0,
  hosts: ["api.anthropic.com", "platform.claude.com"],
  sessionRoot: () => join(homedir(), ".claude/projects"),
  hostVariables: [
    "CLAUDE_CONFIG_DIR",
    "ANTHROPIC_API_KEY",
    "CLAUDE_USAGE_COMMAND",
    "CLAUDE_USAGE_TOKEN_COMMAND",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN_FILE",
  ],
  async readUsage(config: Defaults, renewed = false): Promise<Reading> {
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
      const stop = claudeStopCase(await readCredentials());
      // An expired access token is renewed at once and the read repeated; only a failed renewal puts Claude to sleep.
      if (stop.lapsed && loginMode() === "host" && !renewed)
        if (await this.renewLogin()) return this.readUsage(config, true);
      if (stop.signIn) refused.login = fingerprint(token);
      const error = new LoginError(
        `Claude usage query returned HTTP 401: ${stop.why}${stop.signIn ? "; claude auth login signs in again" : ""}`,
      );
      error.stop = stop;
      throw error;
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
  // The stop reason for a login that failed, from the stored dates.
  async stopCase(): Promise<{ why: string; signIn: boolean }> {
    return claudeStopCase(await readCredentials());
  },
  // Host mode: a warning when the login ends in under three days.
  async loginWarning(): Promise<string | undefined> {
    return loginMode() === "host"
      ? claudeLoginEndWarning(await readCredentials())
      : undefined;
  },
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
    // No CLAUDE_CODE_SUBPROCESS_ENV_SCRUB in either login mode: Claude Code
    // then ignores --dangerously-skip-permissions and forces its default mode,
    // where --print approves nothing, so every command and file edit is
    // refused. Allow rules cannot stand in: they never cover writes under
    // .claude/, and on Linux the scrub also runs each command in Claude Code's
    // own sandbox, which needs socat. Claude Code keeps CLAUDE_CODE_OAUTH_TOKEN
    // out of the commands it runs without the scrub (seen on 2.1.233, 2.1.306,
    // 2.1.336 and 2.1.347).
    const agent = sandcastle.claudeCode(model, {
      captureSessions: false,
      effort: effort as Efforts["claude"],
      env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
    });
    return {
      setupCommand: `cat > ${tokenFile}`,
      setupStdin: await readLogin(),
      agent: privateHomeAgent(agent, {
        env: `export CLAUDE_CODE_OAUTH_TOKEN="$(cat ${tokenFile})"; rm -f ${tokenFile}; `,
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
  signInWith(host) {
    host(this.signIn);
  },
  // Server mode names the operator's setup token instead of a command, so its note says the fix without "run".
  signInVerb: () => (loginMode() === "server" ? "" : "run "),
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
  skillLoadLine(names: string[], index?: Map<string, string>): Prompt {
    const paths = skillPaths(names, index);
    return paths.length
      ? prompt("shared-skill-files#claude", { paths: paths.join(", ") })
      : joinPrompts([]);
  },
  doctorChecks(_models: string[]): [string, () => Promise<string>][] {
    return [];
  },
  // A doctor line on how long the login lasts, starting "WARN" or "OK  ".
  async loginLifetime(): Promise<string | undefined> {
    if (loginMode() === "server") return claudeSetupTokenNote();
    const warning = await this.loginWarning();
    return warning && `WARN ${warning}`;
  },
  doctorNotes(models: string[]): string[] {
    return [
      "Claude pins: " +
        models.join(", ") +
        " (access is verified by Claude when a task starts).",
    ];
  },
});
