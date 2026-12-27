import { MachineStore as _ } from "../../../../src/infrastructure/utils/index.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  codexAuth,
  codexHome,
  codexLoginSource,
  codexSignIn,
  ensureServerHome,
  codexSignOut,
} from "../../../../src/adapters/providers/codex/login.ts";
import { codexAdapter } from "../../../../src/adapters/providers/codex/index.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "codex-server-"));
const seedText = JSON.stringify({
  auth_mode: "chatgpt",
  tokens: { access_token: "a", refresh_token: "SEED-REFRESH" },
});
const mode = (path: string) => statSync(path).mode & 0o777;

// Runs fn as a server-mode machine with its own TODDLER_HOME.
async function server<T>(
  env: Record<string, string | undefined>,
  fn: (toddlerHome: string) => Promise<T> | T,
) {
  const toddlerHome = tmp();
  const all = {
    TODDLER_LOGIN: "server",
    TODDLER_HOME: toddlerHome,
    CODEX_HOME: undefined,
    CODEX_AUTH_JSON_FILE: undefined,
    RUNNER_ENVIRONMENT: undefined,
    ...env,
  };
  const old = Object.fromEntries(
    Object.keys(all).map((k) => [k, process.env[k]]),
  );
  for (const [k, v] of Object.entries(all))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  try {
    return await fn(toddlerHome);
  } finally {
    for (const [k, v] of Object.entries(old))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}
const seedFile = () => {
  const file = join(tmp(), "seed.json");
  writeFileSync(file, seedText);
  return file;
};
// A fake codex that records its arguments and CODEX_HOME, prints a device code, and exits with `status`.
const fakeCodex = (status = 0) => {
  const bin = tmp();
  const record = join(bin, "record.txt");
  const fake = join(bin, "codex");
  writeFileSync(
    fake,
    `#!/usr/bin/env node
require("fs").appendFileSync(${JSON.stringify(record)}, process.argv.slice(2).join(" ") + " @ " + process.env.CODEX_HOME + "\\n");
if (process.argv[2] === "login") {
  console.log("Enter code ABCD-1234");
  require("fs").writeFileSync(process.env.CODEX_HOME + "/auth.json", ${JSON.stringify(seedText)});
}
process.exit(${status});
`,
  );
  chmodSync(fake, 0o755);
  return { path: `${bin}${delimiter}${process.env.PATH}`, record };
};

test("server mode uses $TODDLER_HOME/codex, never ~/.codex or CODEX_HOME", () =>
  server({ CODEX_HOME: "/elsewhere" }, (home) => {
    assert.equal(codexHome(), join(home, "codex"));
  }));

test("a seed fills an empty home once, privately, and never overwrites a login", () =>
  server({ CODEX_AUTH_JSON_FILE: seedFile() }, async (home) => {
    const dir = join(home, "codex");
    const auth = JSON.parse(await codexAuth());
    assert.equal(auth.tokens.refresh_token, "");
    assert.equal(mode(dir), 0o700);
    assert.equal(mode(join(dir, "auth.json")), 0o600);
    assert.match(readFileSync(join(dir, "config.toml"), "utf8"), /"file"/);
    assert.match(codexLoginSource(), /toddler home.*holds a login/);
    // A different seed later changes nothing.
    const other = join(tmp(), "other.json");
    writeFileSync(
      other,
      JSON.stringify({ tokens: { access_token: "DIFFERENT" } }),
    );
    process.env.CODEX_AUTH_JSON_FILE = other;
    assert.equal(JSON.parse(await codexAuth()).tokens.access_token, "a");
  }));

test("no login and no seed puts Codex to sleep naming toddler login codex and CODEX_AUTH_JSON_FILE", () =>
  server({}, async () => {
    assert.match(codexLoginSource(), /holds no login/);
    await assert.rejects(codexAuth(), /CODEX_AUTH_JSON_FILE/);
    await assert.rejects(codexAdapter().checkLogin(), /CODEX_AUTH_JSON_FILE/);
  }));

test("a seed on a GitHub-hosted runner is refused; without the variable it is used", () =>
  server(
    { CODEX_AUTH_JSON_FILE: seedFile(), RUNNER_ENVIRONMENT: "github-hosted" },
    async (home) => {
      await assert.rejects(codexAuth(), /GitHub-hosted runner/);
      assert.ok(!existsSync(join(home, "codex", "auth.json")));
      delete process.env.RUNNER_ENVIRONMENT;
      assert.ok(await codexAuth());
    },
  ));

test("a refused seed never puts its contents in the error", () =>
  server({ CODEX_AUTH_JSON_FILE: seedFile() }, async () => {
    writeFileSync(process.env.CODEX_AUTH_JSON_FILE!, "SEED-REFRESH not json");
    await assert.rejects(
      codexAuth(),
      (e: Error) => !/SEED-REFRESH/.test(e.message),
    );
  }));

test("a login that is not valid JSON is refused without quoting it", () =>
  server({}, async (home) => {
    ensureServerHome();
    writeFileSync(join(home, "codex", "auth.json"), "eyJSECRETTOKEN");
    await assert.rejects(
      codexAuth(),
      (e: Error) =>
        !/eyJ|SECRET/.test(e.message) && /toddler login codex/.test(e.message),
    );
    assert.match(codexLoginSource(), /holds no login/);
  }));

test("toddler login codex runs device auth against the toddler home and shows the code, no token", () =>
  server({}, async (home) => {
    const { path, record } = fakeCodex();
    // codex inherits stdio, so run the sign-in in a child to capture what it prints.
    const child = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import ${JSON.stringify(pathToFileURL(join(process.cwd(), "src/infrastructure/utils/machine.ts")).href)}; import { codexSignIn } from ${JSON.stringify(pathToFileURL(join(process.cwd(), "src/adapters/providers/codex/login.ts")).href)}; process.exitCode = codexSignIn();`,
      ],
      { env: { ...process.env, PATH: path }, encoding: "utf8" },
    );
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /ABCD-1234/);
    assert.ok(!/SEED-REFRESH|access_token/.test(child.stdout + child.stderr));
    const line = readFileSync(record, "utf8");
    assert.match(line, /login --device-auth .* @ .*codex\n/);
    assert.ok(line.endsWith(`${join(home, "codex")}\n`));
    assert.equal(mode(join(home, "codex", "auth.json")), 0o600);
    assert.ok(!line.includes("SEED-REFRESH"));
  }));

test("toddler logout codex removes the login and says whether revocation ran", () =>
  server({ CODEX_AUTH_JSON_FILE: seedFile() }, async (home) => {
    await codexAuth();
    const ok = fakeCodex(0);
    process.env.PATH = ok.path;
    assert.match(codexSignOut(), /revokes it provider-side/);
    assert.ok(!existsSync(join(home, "codex", "auth.json")));
    await codexAuth();
    process.env.PATH = fakeCodex(1).path;
    assert.match(codexSignOut(), /revocation did not happen/);
    assert.ok(!existsSync(join(home, "codex", "auth.json")));
  }));
