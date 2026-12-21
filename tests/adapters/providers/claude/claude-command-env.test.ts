// Owns the real-Claude check that a stage's commands never see the Claude sign-in; leaves how the adapter hands Claude its token to claude-server-token.test.ts and claude.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as sandcastle from "@ai-hero/sandcastle";
import { nativeSandbox, sandboxSkip } from "../../../native-sandbox.ts";
import { blankedSandboxEnv } from "../../../../src/infrastructure/sandbox/agent.ts";
import { claudeAdapter } from "../../../../src/adapters/providers/claude/index.ts";

// A fake model and a fake token stand in for Anthropic's, so the test needs no
// sign-in and spends no allowance; only the claude CLI must be installed.
const claudeSkip =
  spawnSync("claude", ["--version"], { timeout: 30_000 }).status === 0
    ? false
    : "the claude CLI is not installed";

type ToolResult = { text: string; isError: boolean };

// A Messages API on loopback. The first request that offers the Bash tool gets
// one Bash call running `env`; the request carrying its result gets a reply
// that ends the turn. It keeps the authorization each request carried.
async function fakeModel() {
  const auth: string[] = [];
  const results: ToolResult[] = [];
  const toolUseId = "toolu_stage_env";
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const path = (req.url ?? "").split("?")[0];
      if (req.method !== "POST" || path !== "/v1/messages") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          path === "/v1/messages/count_tokens" ? '{"input_tokens":1}' : "{}",
        );
        return;
      }
      auth.push(String(req.headers.authorization ?? ""));
      const request = JSON.parse(body);
      const parts = (request.messages ?? []).flatMap((m: any) =>
        Array.isArray(m.content) ? m.content : [],
      );
      const result = parts.find(
        (p: any) => p?.type === "tool_result" && p.tool_use_id === toolUseId,
      );
      if (result && !results.length)
        results.push({
          text: Array.isArray(result.content)
            ? result.content.map((p: any) => p?.text ?? "").join("\n")
            : String(result.content ?? ""),
          isError: result.is_error === true,
        });
      const offersBash = (request.tools ?? []).some(
        (t: any) => t?.name === "Bash",
      );
      const block =
        offersBash && !result
          ? {
              type: "tool_use",
              id: toolUseId,
              name: "Bash",
              input: { command: "env", description: "Print the environment" },
            }
          : { type: "text", text: "Done." };
      const stop = block.type === "tool_use" ? "tool_use" : "end_turn";
      const message = {
        id: "msg_stage_env",
        type: "message",
        role: "assistant",
        model: request.model,
        content: [block],
        stop_reason: stop,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      };
      if (!request.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(message));
        return;
      }
      const delta =
        block.type === "tool_use"
          ? {
              type: "input_json_delta",
              partial_json: JSON.stringify(block.input),
            }
          : { type: "text_delta", text: block.text };
      const events = [
        {
          type: "message_start",
          message: { ...message, content: [], stop_reason: null },
        },
        {
          type: "content_block_start",
          index: 0,
          content_block:
            block.type === "tool_use"
              ? { ...block, input: {} }
              : { type: "text", text: "" },
        },
        { type: "content_block_delta", index: 0, delta },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: stop, stop_sequence: null },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of events)
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    auth,
    results,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

// Issue 246: a command a Claude stage runs must not see the Claude sign-in.
// Claude Code drops CLAUDE_CODE_OAUTH_TOKEN from its commands itself; a fake
// claude cannot show that, so this runs the installed one.
test(
  "a command run by a real Claude stage does not see CLAUDE_CODE_OAUTH_TOKEN",
  { timeout: 60_000, skip: sandboxSkip || claudeSkip },
  async () => {
    const token = `sk-ant-oat01-${randomBytes(48).toString("base64url")}`;
    const canary = `STAGE_CANARY_${randomBytes(4).toString("hex")}`;
    const root = mkdtempSync(join(tmpdir(), "toddler-claude-command-env-"));
    const repo = join(root, "repo");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    execFileSync("git", [
      "-C",
      repo,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "f",
    ]);
    const model = await fakeModel();
    let sandbox: sandcastle.Sandbox | undefined;
    try {
      // The canary goes in through the sandbox's env, as toddler's own
      // variables do, to show a command inherits what the stage was given.
      sandbox = await sandcastle.createSandbox({
        cwd: repo,
        branch: "command-env",
        sandbox: await nativeSandbox({
          env: {
            ...blankedSandboxEnv(repo),
            ANTHROPIC_BASE_URL: model.url,
            [canary]: "inherited",
          },
        }),
      });
      const built = await claudeAdapter(async () => token).buildAgent({
        sandcastle,
        model: "claude-haiku-5-5",
      });
      const setup = await sandbox.exec(`umask 077; ${built.setupCommand}`, {
        stdin: built.setupStdin,
      });
      assert.equal(setup.exitCode, 0);
      await sandbox.run({
        agent: built.agent,
        prompt: "Run env with the Bash tool.",
        maxIterations: 1,
        name: "command-env",
        logging: { type: "file", path: join(root, "agent.log") },
      });
    } finally {
      await sandbox?.close();
      await model.close();
      rmSync(root, { recursive: true, force: true });
    }
    // Claude held the sign-in: it signed every model request with the token.
    assert.ok(model.auth.length > 0);
    for (const sent of model.auth) assert.equal(sent, `Bearer ${token}`);
    assert.equal(model.results.length, 1, "Claude ran the Bash call");
    const [seen] = model.results;
    assert.equal(seen.isError, false, seen.text.slice(0, 300));
    const names = new Set(
      seen.text.split("\n").map((line) => line.split("=", 1)[0]),
    );
    assert.ok(names.has(canary), "the command inherited the stage's env");
    assert.ok(
      !names.has("CLAUDE_CODE_OAUTH_TOKEN"),
      "the command saw CLAUDE_CODE_OAUTH_TOKEN",
    );
    assert.ok(!seen.text.includes(token), "a variable held the token");
  },
);
