// Owns Claude login and credentials; leaves usage and agent construction to sibling files.
import { loginMode } from "../../machine.ts";
import { command } from "../../process.ts";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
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
