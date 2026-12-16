import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { MachineStore } from "../../../src/machine.ts";
import {
  codexAuth,
  codexLoginLeft,
} from "../../../src/providers/codex/login.ts";
import { codexAdapter } from "../../../src/providers/codex/index.ts";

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
  assert.match(built.setupCommand!, /umask 077/);
  assert.match(built.setupCommand!, /cat > /);
  assert.ok(!JSON.stringify(built.setupCommand).includes("TOKEN-BODY"));
  assert.ok(!JSON.stringify(built.agent).includes("TOKEN-BODY"));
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
