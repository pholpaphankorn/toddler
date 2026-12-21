import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  statSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { MachineStore } from "../../../../src/infrastructure/utils/index.ts";
import {
  codexAuth,
  codexLoginLeft,
} from "../../../../src/adapters/providers/codex/login.ts";
import {
  codexAdapter,
  codexSetupCommand,
} from "../../../../src/adapters/providers/codex/index.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "codex-login-"));
const jwt = (exp: number) =>
  `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`;
const authFile = (home: string, expInMs: number) => {
  mkdirSync(home, { recursive: true });
  const file = join(home, "auth.json");
  writeFileSync(
    file,
    JSON.stringify({
      auth_mode: "chatgpt",
      tokens: {
        access_token: jwt(Math.floor((Date.now() + expInMs) / 1000)),
        refresh_token: "SECRET-REFRESH",
        id_token: "id",
      },
      last_refresh: "x",
    }),
  );
  return file;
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

test("the sandbox auth.json holds an empty refresh token, which Codex requires", async () => {
  const home = tmp();
  authFile(home, 3_600_000);
  await withEnv({ CODEX_HOME: home }, async () => {
    const auth = await codexAuth();
    assert.ok(!auth.includes("SECRET-REFRESH"));
    assert.equal(JSON.parse(auth).tokens.refresh_token, "");
    assert.ok(JSON.parse(auth).tokens.access_token);
  });
});

test("the login reaches the sandbox only through setup stdin into a 0600 file", async () => {
  const adapter = codexAdapter(async () => "TOKEN-BODY");
  const built = await adapter.buildAgent({
    sandcastle: { codex: () => ({ env: {} }) },
    model: "m",
    effort: "low",
  } as any);
  assert.equal(built.setupStdin, "TOKEN-BODY");
  assert.equal(built.setupCommand, codexSetupCommand);
  assert.ok(!JSON.stringify(built.setupCommand).includes("TOKEN-BODY"));
  assert.ok(!JSON.stringify(built.agent).includes("TOKEN-BODY"));
  const home = tmp();
  const setup = spawnSync(
    "/bin/sh",
    ["-c", `umask 022; ${built.setupCommand}`],
    {
      input: built.setupStdin,
      env: { ...process.env, HOME: home },
      encoding: "utf8",
    },
  );
  assert.equal(setup.status, 0, setup.stderr);
  const file = join(home, ".codex", "auth.json");
  assert.equal(readFileSync(file, "utf8"), "TOKEN-BODY");
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("renewal runs the app-server against the login's own home and writes no second copy", async () => {
  const home = tmp();
  const file = authFile(home, 1000);
  const before = readFileSync(file, "utf8");
  const bin = tmp();
  const record = join(tmp(), "home.txt");
  const fake = join(bin, "codex");
  writeFileSync(
    fake,
    `#!/usr/bin/env node
const fs = require("fs");
fs.appendFileSync(${JSON.stringify(record)}, process.env.CODEX_HOME + "\\n");
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.id) console.log(JSON.stringify({ id: m.id, result: {} }));
});
`,
  );
  chmodSync(fake, 0o755);
  await withEnv(
    { CODEX_HOME: home, PATH: `${bin}${delimiter}${process.env.PATH}` },
    async () => {
      const lock = <T>(fn: () => Promise<T>) => fn();
      const adapter = codexAdapter(
        undefined,
        undefined,
        undefined,
        undefined,
        lock,
      );
      assert.equal(await adapter.renewLogin(), true);
    },
  );
  assert.equal(readFileSync(record, "utf8").trim(), home);
  // toddler wrote nothing: the login file is untouched and no other auth.json appeared.
  assert.equal(readFileSync(file, "utf8"), before);
  assert.deepEqual(readdirSync(home), ["auth.json"]);
});

test("an access token expiring before the stage timeout reads as short; one with time left does not", async () => {
  const home = tmp();
  await withEnv({ CODEX_HOME: home }, async () => {
    authFile(home, 60_000);
    const stage = 30 * 60_000;
    assert.ok((await codexLoginLeft())! < stage);
    authFile(home, 2 * 3_600_000);
    assert.ok((await codexLoginLeft())! >= stage);
  });
});

test("two renewals that need one cause a single refresh", async () => {
  const dir = tmp();
  const live = { startTime: async (pid: number) => `t${pid}` };
  let left = 1000;
  let refreshes = 0;
  const make = (pid: number) =>
    codexAdapter(
      async () => "",
      async () => {},
      async () => {
        refreshes++;
        await new Promise((r) => setTimeout(r, 50));
        left = 10 * 3_600_000;
      },
      async () => left,
      (fn) => new MachineStore({ dir, pids: live, pid }).withLock(fn),
    );
  const need = 30 * 60_000;
  const results = await Promise.all([
    make(1).renewLogin(need),
    make(2).renewLogin(need),
  ]);
  assert.deepEqual(results, [true, true]);
  assert.equal(refreshes, 1);
});

test("a failing refresh reports false", async () => {
  const adapter = codexAdapter(
    async () => "",
    async () => {},
    async () => {
      throw new Error("no");
    },
    async () => 0,
    (fn) => fn(),
  );
  assert.equal(await adapter.renewLogin(1), false);
});

// Issue: a setup command run on the host by a fake sandbox emptied the real ~/.codex/auth.json (TODD-81).
const runSetup = (home: string, stdin: string, env: NodeJS.ProcessEnv = {}) =>
  spawnSync("/bin/sh", ["-c", `umask 077; ${codexSetupCommand}`], {
    input: stdin,
    env: { ...process.env, HOME: home, ...env },
    encoding: "utf8",
  });

test("setup writes a non-empty login by rename into a sandbox home with mode 0600", () => {
  const home = tmp();
  const result = runSetup(home, '{"tokens":{}}');
  assert.equal(result.status, 0, result.stderr);
  const file = join(home, ".codex", "auth.json");
  assert.equal(readFileSync(file, "utf8"), '{"tokens":{}}');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(join(home, ".codex")), ["auth.json"]);
});

test("setup with an empty stdin keeps an existing login and fails", () => {
  const home = tmp();
  mkdirSync(join(home, ".codex"));
  writeFileSync(join(home, ".codex", "auth.json"), "KEEP-ME");
  const result = runSetup(home, "");
  assert.notEqual(result.status, 0);
  assert.equal(
    readFileSync(join(home, ".codex", "auth.json"), "utf8"),
    "KEEP-ME",
  );
  assert.deepEqual(readdirSync(join(home, ".codex")), ["auth.json"]);
});

test("setup refuses the account's own home", () => {
  // A stand-in perl reports a scratch folder as the account's home; no real home is ever written.
  const bin = tmp();
  writeFileSync(join(bin, "perl"), '#!/bin/sh\nprintf %s "$ACCOUNT_HOME"\n');
  chmodSync(join(bin, "perl"), 0o755);
  const home = tmp();
  const result = runSetup(home, "NEW-LOGIN", {
    ACCOUNT_HOME: home,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /refusing/);
  assert.ok(!existsSync(join(home, ".codex")));
});
