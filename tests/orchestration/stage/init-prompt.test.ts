import test from "node:test";
import assert from "node:assert/strict";
import "../../../src/adapters/providers/index.ts";
import { codexAdapter } from "../../../src/adapters/providers/codex/index.ts";
import { claudeAdapter } from "../../../src/adapters/providers/claude/index.ts";
import { fixture } from "../../runner-fixture.ts";
import type { Stage } from "../../../src/orchestration/stage/index.ts";

// Spec 14, init proposes commands: the agent names the commands it wants in the block the host parses, only for the fields still empty.
function setup() {
  const prompts: string[] = [];
  const sandcastle = {
    codex: (model: string) => ({ model }),
    claudeCode: (model: string) => ({ model }),
    createSandbox: async () => ({
      worktreePath: "/fixture/init",
      close: async () => ({}),
      exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      run: async ({ prompt }: { prompt: string }) => {
        prompts.push(prompt);
        const tag = /<(toddler-commands)>/.exec(prompt)?.[1];
        return {
          stdout: `Looked.\n<${tag}>${JSON.stringify({ install: "npm ci", verify: "npm test" })}</${tag}>`,
        };
      },
    }),
  };
  const login = async () => {};
  const { stage } = fixture(
    {},
    {
      sandcastle,
      providers: {
        codex: { ...codexAdapter(async () => ""), checkLogin: login },
        claude: { ...claudeAdapter(async () => ""), checkLogin: login },
      },
    },
  );
  return { stage: stage as Stage, prompts };
}

test("the init prompt asks for the commands block the host parses", async () => {
  const { stage, prompts } = setup();
  const { commands } = await stage.proposeCommands({
    install: "",
    format: "",
    verify: "",
  });
  assert.equal(prompts.length, 1);
  assert.deepEqual(commands, { install: "npm ci", verify: "npm test" });
  assert.match(prompts[0], /ONE line and run from the repository root/);
  assert.match(prompts[0], /Do not modify files or commit\./);
});

test("the init prompt asks only for the fields still empty", async () => {
  const { stage, prompts } = setup();
  await stage.proposeCommands({ install: "npm ci", format: "", verify: "" });
  assert.match(prompts[0], /propose shell commands for: format, verify\./);
  assert.doesNotMatch(prompts[0], /for: install/);
});
