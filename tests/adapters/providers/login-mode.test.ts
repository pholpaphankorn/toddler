import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loginMode } from "../../../src/infrastructure/utils/index.ts";
import {
  claudeCredentials,
  claudeLoginSource,
} from "../../../src/adapters/providers/claude/login.ts";
import {
  codexAuth,
  codexLoginSource,
} from "../../../src/adapters/providers/codex/login.ts";

const dirWith = (settings?: object) => {
  const dir = mkdtempSync(join(tmpdir(), "login-mode-"));
  if (settings)
    writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  return dir;
};

async function withEnv<T>(env: Record<string, string>, fn: () => Promise<T>) {
  const old = Object.fromEntries(
    Object.keys(env).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(old))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}

test("the default is host, and CI alone changes nothing", () => {
  assert.equal(loginMode({}, dirWith()), "host");
  assert.equal(loginMode({ CI: "true" }, dirWith()), "host");
});

test("the environment selects server, and wins over the settings file", () => {
  assert.equal(loginMode({ TODDLER_LOGIN: "server" }, dirWith()), "server");
  assert.equal(loginMode({}, dirWith({ login: "server" })), "server");
  assert.equal(
    loginMode({ TODDLER_LOGIN: "host" }, dirWith({ login: "server" })),
    "host",
  );
});

test("an unknown value names the accepted values", () => {
  assert.throws(
    () => loginMode({ TODDLER_LOGIN: "cloud" }, dirWith()),
    /host, server/,
  );
  assert.throws(() => loginMode({}, dirWith({ login: "x" })), /host, server/);
});

test("host mode on Linux reads the credentials file and auth.json from fake homes", async () => {
  const claude = mkdtempSync(join(tmpdir(), "claude-home-"));
  writeFileSync(
    join(claude, ".credentials.json"),
    JSON.stringify({
      claudeAiOauth: { accessToken: "sentinel-9f3", expiresAt: 1 },
    }),
  );
  const codex = mkdtempSync(join(tmpdir(), "codex-home-"));
  mkdirSync(codex, { recursive: true });
  writeFileSync(
    join(codex, "auth.json"),
    JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "a" } }),
  );
  await withEnv({ CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex }, async () => {
    delete process.env.TODDLER_LOGIN;
    assert.equal(
      (await claudeCredentials(async () => ""))?.accessToken,
      "sentinel-9f3",
    );
    assert.equal(JSON.parse(await codexAuth()).tokens.access_token, "a");
    process.env.TODDLER_LOGIN = "server";
    process.env.TODDLER_HOME = mkdtempSync(join(tmpdir(), "th-"));
    assert.equal(await claudeCredentials(async () => ""), undefined);
    await assert.rejects(codexAuth(), /no login/);
    assert.match(claudeLoginSource(), /environment token/);
    assert.match(codexLoginSource(), /toddler home/);
    assert.ok(!claudeLoginSource().includes("sentinel-9f3"));
  });
});
