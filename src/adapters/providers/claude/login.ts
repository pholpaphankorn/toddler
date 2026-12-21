// Owns Claude login and credentials; leaves usage and agent construction to sibling files.
import { loginMode } from "../../../infrastructure/utils/index.ts";
import { command } from "../../../infrastructure/utils/index.ts";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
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
export interface ClaudeCredentials {
  accessToken?: string;
  // When the access token lapses (it renews itself while the login lasts).
  expiresAt?: number;
  // When the login itself ends; renewing never extends it. Only its date is ever read.
  refreshTokenExpiresAt?: number;
}
// Where the login is read from, for doctor; never the login itself.
export const claudeLoginSource = () =>
  loginMode() === "server"
    ? "environment token (cannot read quota until a stage has run)"
    : process.platform === "darwin" && !process.env.CLAUDE_CONFIG_DIR
      ? "host Keychain"
      : "host credentials file";
// Claude Code names a login's Keychain entry after its config folder: the default
// folder has the plain name, a set CLAUDE_CONFIG_DIR adds the first 8 hex digits of
// sha256 of that folder's path.
export function claudeKeychainService(configDir: string | undefined): string {
  if (!configDir) return "Claude Code-credentials";
  const digest = createHash("sha256").update(configDir).digest("hex");
  return `Claude Code-credentials-${digest.slice(0, 8)}`;
}
const readKeychain = () =>
  command(
    "/usr/bin/security",
    [
      "find-generic-password",
      "-s",
      claudeKeychainService(process.env.CLAUDE_CONFIG_DIR),
      "-w",
    ],
    { timeout: 5_000 },
  );
// A set CLAUDE_CONFIG_DIR names its own login (a smoke run, a second account). Its
// Keychain entry is read only when the folder holds no login file of its own.
export async function claudeCredentials(
  keychain: () => Promise<string> = readKeychain,
): Promise<ClaudeCredentials | undefined> {
  // Server logins come from other sources, not the host's Keychain or ~/.claude.
  if (loginMode() === "server") return undefined;
  const fromKeychain = async (): Promise<ClaudeCredentials | undefined> => {
    try {
      const found = JSON.parse(await keychain()).claudeAiOauth;
      if (found?.accessToken) return found;
    } catch {}
    return undefined;
  };
  if (!process.env.CLAUDE_CONFIG_DIR) {
    const found = await fromKeychain();
    if (found) return found;
  }
  try {
    const root = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
    const found = JSON.parse(
      await readFile(join(root, ".credentials.json"), "utf8"),
    ).claudeAiOauth;
    if (found?.accessToken) return found;
  } catch {}
  if (process.env.CLAUDE_CONFIG_DIR) return fromKeychain();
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

const DAY_MS = 86_400_000;
const day = (at: number) => new Date(at).toDateString().slice(4);
// Why a Claude login has stopped working, from its dates alone. Only a login that is
// past its end date or was refused needs a new sign-in: a lapsed access token is
// renewed by toddler, so one that would not renew is retried, not signed in again.
export function claudeStopCase(
  credentials: ClaudeCredentials | undefined,
  now = Date.now(),
): { why: string; signIn: boolean; lapsed: boolean } {
  const ends = credentials?.refreshTokenExpiresAt;
  if (ends !== undefined && ends <= now)
    return { why: `login ended ${day(ends)}`, signIn: true, lapsed: false };
  const lapsed = credentials?.expiresAt;
  if (lapsed !== undefined && lapsed <= now)
    return {
      why: "access token expired and would not renew; toddler retries on its next recheck",
      signIn: false,
      lapsed: true,
    };
  return { why: "login refused (revoked)", signIn: true, lapsed: false };
}
// Host mode: a warning when the login ends within three days, naming the date.
export function claudeLoginEndWarning(
  credentials: ClaudeCredentials | undefined,
  now = Date.now(),
): string | undefined {
  const ends = credentials?.refreshTokenExpiresAt;
  if (ends === undefined || ends - now >= 3 * DAY_MS) return undefined;
  return ends <= now
    ? `Claude login ended ${day(ends)}; run claude auth login`
    : `Claude login ends ${day(ends)} (${Math.ceil((ends - now) / DAY_MS)} day(s) left); run claude auth login before then`;
}
// Server mode: a setup token lasts a year from when it was made, which the file's last change stands for.
// Warns in the month before a year has passed; undefined when the token comes from the environment, which has no date.
export async function claudeSetupTokenNote(
  env: NodeJS.ProcessEnv = process.env,
  now = Date.now(),
): Promise<string | undefined> {
  const file = env.CLAUDE_CODE_OAUTH_TOKEN_FILE;
  if (!file) return undefined;
  const changed = (await stat(file)).mtimeMs;
  const age = Math.floor((now - changed) / DAY_MS);
  const note = `Claude setup token file last changed ${day(changed)} (${age} days ago)`;
  return age >= 335
    ? `WARN ${note}; a setup token lasts one year, run claude setup-token for a new one`
    : `OK   ${note}; a setup token lasts one year`;
}
