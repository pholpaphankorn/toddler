// Owns Claude server token tests; leaves other login and adapter coverage to sibling tests.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hostOnlyVariables } from "../../../../src/infrastructure/sandbox/agent.ts";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../../../../src/domain/quota/index.ts";
import { claudeAdapter } from "../../../../src/adapters/providers/claude/index.ts";
import { serverClaudeToken } from "../../../../src/adapters/providers/claude/login.ts";

const fake = <T>(value: unknown) => value as T;

test("server mode reads the setup token from the environment or a private file, and names both variables when it is missing", async () => {
  const root = mkdtempSync(join(tmpdir(), "claude-server-token-"));
  const file = join(root, "token");
  writeFileSync(file, "from-file\n", { mode: 0o600 });
  try {
    assert.equal(
      await serverClaudeToken({ CLAUDE_CODE_OAUTH_TOKEN: "from-env" }),
      "from-env",
    );
    assert.equal(
      await serverClaudeToken({
        CLAUDE_CODE_OAUTH_TOKEN: "from-env",
        CLAUDE_CODE_OAUTH_TOKEN_FILE: file,
      }),
      "from-file",
    );
    chmodSync(file, 0o640);
    await assert.rejects(
      serverClaudeToken({ CLAUDE_CODE_OAUTH_TOKEN_FILE: file }),
      (error: Error) =>
        error.message.includes(file) && !error.message.includes("from-file"),
    );
    for (const env of [{}, { CLAUDE_CODE_OAUTH_TOKEN: "  " }])
      await assert.rejects(
        serverClaudeToken(env),
        /CLAUDE_CODE_OAUTH_TOKEN .*CLAUDE_CODE_OAUTH_TOKEN_FILE/,
      );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The defect this guards: with CLAUDE_CODE_SUBPROCESS_ENV_SCRUB set, Claude Code
// forces its default permission mode, and a server-mode stage's every command
// and file edit was refused as needing approval.
test("neither login mode sets CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, and the server token never enters a command", async () => {
  const token = "sk-ant-oat01-distinct-fake-token";
  const build = async () => {
    let env: any;
    const built = await claudeAdapter(async () => token).buildAgent({
      sandcastle: fake({
        claudeCode: (_m: string, options: any) => {
          env = options.env;
          return { buildPrintCommand: () => ({ command: "native-cli" }) };
        },
      }),
      model: "m",
    });
    return { env, built };
  };
  const saved = process.env.TODDLER_LOGIN;
  try {
    process.env.TODDLER_LOGIN = "server";
    const server = await build();
    assert.ok(!("CLAUDE_CODE_SUBPROCESS_ENV_SCRUB" in server.env));
    assert.equal(server.built.setupStdin, token);
    assert.ok(!server.built.setupCommand.includes(token));
    assert.ok(!JSON.stringify(server.env).includes(token));
    const run = server.built.agent
      .buildPrintCommand({} as never)
      .command.replaceAll("'\\''", "'");
    assert.ok(!run.includes(token));
    // Blanked (a .sandcastle/.env copy included) before the file is read into the agent's environment.
    assert.ok(
      run.indexOf("CLAUDE_CODE_OAUTH_TOKEN_FILE;") <
        run.indexOf('export CLAUDE_CODE_OAUTH_TOKEN="$(cat'),
    );
    process.env.TODDLER_LOGIN = "host";
    assert.ok(!("CLAUDE_CODE_SUBPROCESS_ENV_SCRUB" in (await build()).env));
  } finally {
    if (saved === undefined) delete process.env.TODDLER_LOGIN;
    else process.env.TODDLER_LOGIN = saved;
  }
});

test("the token reaches the agent only via setup stdin and a 0600 file, even when .sandcastle/.env declares it", async () => {
  const token = "sk-ant-oat01-env-case-fake-token";
  const home = mkdtempSync(join(tmpdir(), "claude-token-home-"));
  const seen = join(home, "seen");
  const saved = process.env.TODDLER_LOGIN;
  try {
    process.env.TODDLER_LOGIN = "server";
    const built = await claudeAdapter(async () => token).buildAgent({
      sandcastle: fake({
        claudeCode: () => ({
          buildPrintCommand: () => ({
            command: `env > ${seen}.env; (ps -axo command > ${seen}.ps) 2>/dev/null; true`,
          }),
        }),
      }),
      model: "m",
    });
    for (const name of [
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CODE_OAUTH_TOKEN_FILE",
    ])
      assert.ok(hostOnlyVariables().includes(name));
    assert.ok(!built.setupCommand.includes(token));
    // What Sandcastle gives every exec: a .sandcastle/.env key, blanked by the provider's env.
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: home,
      ...Object.fromEntries(hostOnlyVariables().map((n) => [n, ""])),
    };
    assert.ok(!JSON.stringify(env).includes(token));
    const setup = spawnSync(
      "/bin/sh",
      ["-c", `umask 077; ${built.setupCommand}`],
      { env, input: built.setupStdin },
    );
    assert.equal(setup.status, 0);
    const file = join(home, ".toddler-claude-token");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(readFileSync(file, "utf8"), token);
    const cmd = built.agent.buildPrintCommand({} as never).command;
    assert.ok(!cmd.includes(token));
    const run = spawnSync("/bin/sh", ["-c", cmd], { env });
    assert.equal(run.status, 0);
    assert.ok(!existsSync(file), "token file is gone after the agent starts");
    const agentEnv = readFileSync(`${seen}.env`, "utf8");
    assert.ok(agentEnv.includes(`CLAUDE_CODE_OAUTH_TOKEN=${token}`));
    assert.ok(!agentEnv.includes("CLAUDE_CODE_OAUTH_TOKEN_FILE"));
    assert.ok(!readFileSync(`${seen}.ps`, "utf8").includes(token));
  } finally {
    if (saved === undefined) delete process.env.TODDLER_LOGIN;
    else process.env.TODDLER_LOGIN = saved;
    rmSync(home, { recursive: true, force: true });
  }
});
