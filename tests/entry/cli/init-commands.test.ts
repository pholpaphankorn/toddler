import test from "node:test";
import assert from "node:assert/strict";
import "../../../src/adapters/providers/index.ts";
import { codexAdapter } from "../../../src/adapters/providers/codex/index.ts";
import { claudeAdapter } from "../../../src/adapters/providers/claude/index.ts";
import { elapse, fixture } from "../../runner-fixture.ts";
import type { Stage } from "../../../src/orchestration/stage/index.ts";

const none = { install: "", format: "", verify: "" };
const answer = (commands: object) =>
  `Looked around.\n<toddler-commands>${JSON.stringify(commands)}</toddler-commands>`;

// A fake sandcastle: the first sandbox's agent answers `proposal`; commands in the next one exit as `exits` says.
function setup(
  proposal: string,
  exits: Record<string, { exitCode: number; stdout?: string } | "hang"> = {},
  signedIn = true,
) {
  const ran: string[] = [];
  const sandcastle = {
    codex: (model: string) => ({ model }),
    claudeCode: (model: string) => ({ model }),
    createSandbox: async () => ({
      worktreePath: "/fixture/init",
      close: async () => ({}),
      exec: async (command: string) => {
        ran.push(command);
        const exit = exits[command] ?? { exitCode: 0 };
        if (exit === "hang") return new Promise(() => {});
        return { stdout: "", stderr: "", ...exit };
      },
      run: async () => ({ stdout: proposal }),
    }),
  };
  const login = async () => {
    if (!signedIn) throw new Error("not signed in");
  };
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
  return { stage: stage as Stage, ran };
}

test("init commands: only the passing ones are kept", async () => {
  const { stage, ran } = setup(
    answer({ install: "npm ci", format: "npm run fmt", verify: "npm test" }),
    { "npm run fmt": { exitCode: 1, stdout: "a\nb\nboom\n" } },
  );
  const { commands, notes } = await stage.proposeCommands(none);
  assert.deepEqual(commands, { install: "npm ci", verify: "npm test" });
  assert.deepEqual(
    ran.filter((c) => c.startsWith("npm")),
    ["npm ci", "npm run fmt", "npm test"],
  );
  assert.match(notes.join("\n"), /format: `npm run fmt` failed[^]*boom/);
});

test("init commands: a timed-out command is not kept", async () => {
  const { stage } = setup(answer({ install: "npm ci", verify: "npm test" }), {
    "npm test": "hang",
  });
  const running = stage.proposeCommands(none);
  await new Promise((resolve) => setTimeout(resolve, 50));
  elapse(24 * 60);
  const { commands, notes } = await running;
  assert.deepEqual(commands, { install: "npm ci" });
  assert.match(notes.join("\n"), /verify.*ran past/);
});

test("init commands: a set field is neither run nor replaced", async () => {
  const { stage, ran } = setup(
    answer({ install: "other", format: "npm run fmt", verify: "npm test" }),
  );
  const { commands } = await stage.proposeCommands({
    ...none,
    install: "npm ci",
  });
  assert.deepEqual(commands, { format: "npm run fmt", verify: "npm test" });
  assert.ok(!ran.includes("other") && !ran.includes("npm ci"));
});

test("init commands: a multi-line command is not run or kept", async () => {
  const { stage, ran } = setup(
    answer({ install: "npm ci\nrm -rf x", verify: "npm test" }),
  );
  const { commands, notes } = await stage.proposeCommands(none);
  assert.deepEqual(commands, { verify: "npm test" });
  assert.ok(!ran.some((c) => c.includes("rm -rf")));
  assert.match(notes.join("\n"), /install: not run/);
});

test("init commands: with no provider nothing is proposed", async () => {
  const { stage, ran } = setup(answer({ verify: "npm test" }), {}, false);
  const { commands, notes } = await stage.proposeCommands(none);
  assert.deepEqual(commands, {});
  assert.deepEqual(ran, []);
  assert.match(notes.join("\n"), /No provider is available/);
});
