// Owns the local Codex login: home, seeding, sign-in/out and auth; leaves usage and RPC to other files.
import { subscriptionEnv } from "../../../infrastructure/utils/index.ts";
import { readFile } from "node:fs/promises";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loginMode, machineDir } from "../../../infrastructure/utils/index.ts";
import { spawnSync } from "node:child_process";
// The login's own home: ~/.codex in host mode, CODEX_HOME if set; in server mode the one toddler owns, $TODDLER_HOME/codex.
export const codexHome = () =>
  loginMode() === "server"
    ? join(machineDir(), "codex")
    : (process.env.CODEX_HOME ?? join(homedir(), ".codex"));
// True only for a file-backed ChatGPT login that codexAuth would accept.
export const holdsLogin = () => {
  try {
    const auth = JSON.parse(
      readFileSync(join(codexHome(), "auth.json"), "utf8"),
    );
    return Boolean(auth.tokens?.access_token) && auth.auth_mode !== "apikey";
  } catch {
    return false;
  }
};
export const codexLoginSource = () =>
  loginMode() === "server"
    ? `toddler home (${codexHome()}; ${holdsLogin() ? "holds a login" : "holds no login"})`
    : "host auth.json";
// Server mode keeps Codex's login in the toddler home, so setup checks that, never ~/.codex.
export function codexServerSetup() {
  if (holdsLogin()) console.log(`codex: signed in (${codexLoginSource()})`);
  else
    console.log(
      "codex: no login in the toddler home; run toddler login codex (or set CODEX_AUTH_JSON_FILE to seed it)",
    );
}

// The server home: private folder, Codex's file store pinned.
export function ensureServerHome(): string {
  const home = codexHome();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  try {
    writeFileSync(
      join(home, "config.toml"),
      'cli_auth_credentials_store = "file"\n',
      { mode: 0o600, flag: "wx" },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return home;
}
// Seeds the server home once from CODEX_AUTH_JSON_FILE, only when it holds no login. Errors name the cause, never the seed's contents.
function seedServerHome(env: NodeJS.ProcessEnv = process.env): void {
  const home = ensureServerHome();
  const file = join(home, "auth.json");
  if (existsSync(file)) return;
  const seed = env.CODEX_AUTH_JSON_FILE;
  if (!seed)
    throw new Error(
      `Codex has no login in the toddler home (${home}) and no seed: set CODEX_AUTH_JSON_FILE to a seed file`,
    );
  if (env.RUNNER_ENVIRONMENT === "github-hosted")
    throw new Error(
      "CODEX_AUTH_JSON_FILE is refused on a GitHub-hosted runner: a fresh runner reuses the seed every run, and the first refresh rotates its refresh token. Hosted CI runs Claude only",
    );
  let text: string;
  try {
    text = readFileSync(seed, "utf8");
    if (!JSON.parse(text).tokens?.access_token) throw 0;
  } catch {
    throw new Error(
      `CODEX_AUTH_JSON_FILE (${seed}) is not a readable Codex auth.json with a ChatGPT login`,
    );
  }
  try {
    writeFileSync(file, text, { mode: 0o600, flag: "wx" });
  } catch (error) {
    // Another run seeded it first.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}
// `toddler login codex`: device-code sign-in against the toddler home. Codex prints the code, never a token.
export function codexSignIn(): number {
  if (loginMode() !== "server")
    throw new Error(
      "toddler login codex is for server mode (TODDLER_LOGIN=server); in host mode run codex login",
    );
  const home = ensureServerHome();
  const result = spawnSync(
    "codex",
    ["login", "--device-auth", "-c", 'cli_auth_credentials_store="file"'],
    { stdio: "inherit", env: { ...subscriptionEnv(), CODEX_HOME: home } },
  );
  if (result.status === 0 && existsSync(join(home, "auth.json")))
    chmodSync(join(home, "auth.json"), 0o600);
  return result.status ?? 1;
}
// `toddler logout codex`: Codex revokes provider-side where it can, then the local login is deleted either way.
export function codexSignOut(): string {
  if (loginMode() !== "server")
    throw new Error(
      "toddler logout codex is for server mode (TODDLER_LOGIN=server); in host mode run codex logout",
    );
  const home = codexHome();
  if (!existsSync(join(home, "auth.json")))
    return `No Codex login in the toddler home (${home})`;
  const result = spawnSync("codex", ["logout"], {
    stdio: "ignore",
    env: { ...subscriptionEnv(), CODEX_HOME: home },
  });
  const revoked = result.status === 0;
  rmSync(join(home, "auth.json"), { force: true });
  return revoked
    ? `Removed the Codex login from ${home}; codex logout ran, which revokes it provider-side on a best-effort basis (Codex does not report a failed revoke)`
    : `Removed the Codex login from ${home}; provider-side revocation did not happen (codex logout failed), so revoke it in your ChatGPT security settings`;
}
// A sandbox gets the access token only: a second holder of the refresh token would rotate it and break the host login. The key stays, empty: Codex 0.174 requires refresh_token in the file and without it ignores the ChatGPT login, falls back to the API and fails on its first request ("failed to connect to Responses WebSocket", then a 401).
export async function codexAuth(): Promise<string> {
  if (loginMode() === "server") seedServerHome();
  const needs = `Codex needs a file-backed ChatGPT login; run ${loginMode() === "server" ? "toddler login codex" : "codex login"}`;
  let auth;
  try {
    auth = JSON.parse(await readFile(join(codexHome(), "auth.json"), "utf8"));
  } catch (error) {
    // A JSON parse error quotes part of the file, which holds the login.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw error;
    throw new Error(`${needs} (auth.json is not valid JSON)`);
  }
  if (!auth.tokens?.access_token || auth.auth_mode === "apikey") {
    throw new Error(needs);
  }
  return JSON.stringify({
    auth_mode: "chatgpt",
    tokens: { ...auth.tokens, refresh_token: "" },
    last_refresh: auth.last_refresh,
  });
}
// Milliseconds the host access token has left (JWT `exp`), or undefined when unknown.
export async function codexLoginLeft(): Promise<number | undefined> {
  try {
    const auth = JSON.parse(await codexAuth());
    const payload = auth.tokens.access_token.split(".")[1];
    const { exp } = JSON.parse(Buffer.from(payload, "base64url").toString());
    return typeof exp === "number" ? exp * 1000 - Date.now() : undefined;
  } catch {
    return undefined;
  }
}
