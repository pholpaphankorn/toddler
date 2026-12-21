import test from "node:test";
import assert from "node:assert/strict";
import { checkFindings } from "../../../src/domain/findings/index.ts";
import { redTeamPrompt } from "../../../src/orchestration/security/index.ts";

// Spec 20, the security role: a red-team session attacks only its scratch repository, and what it says passes the vault before a model sees it.
test("the red-team prompt names its scratch folder, asks for the findings block and passes the vault", () => {
  const guarded: string[] = [];
  const vault = {
    guard: (text: string) => (guarded.push(text), `guarded:${text}`),
  };
  const prompt = redTeamPrompt("/scratch/red-team-1", vault as never);
  assert.equal(guarded.length, 1);
  assert.ok(prompt.startsWith("guarded:"));
  assert.ok(
    guarded[0].includes(
      "attack only the disposable scratch repository at /scratch/red-team-1. Use no real credentials and no production data.",
    ),
  );
  const tag = /in a <(sandcastle-findings)> block/.exec(guarded[0])?.[1];
  assert.ok(tag, "the prompt names the findings block");
  assert.deepEqual(
    checkFindings(`<${tag}>{"findings":[]}</${tag}>`, {} as never),
    [],
  );
  assert.match(guarded[0], /"repro" shell command that exits non-zero/);
});
