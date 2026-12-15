import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../src/quota.ts";
import { claudeAdapter, serverClaudeToken } from "../src/providers/claude.ts";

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

test("server mode sets CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, host mode does not, and the token never enters a command", async () => {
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
    assert.equal(server.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, "1");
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
    assert.equal(
      (await build()).env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB,
      undefined,
    );
  } finally {
    if (saved === undefined) delete process.env.TODDLER_LOGIN;
    else process.env.TODDLER_LOGIN = saved;
  }
});
