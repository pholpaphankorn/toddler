import test from "node:test";
import { savedPrompt } from "../../../src/infrastructure/utils/index.ts";
import assert from "node:assert/strict";
import { runAgent } from "../../../src/orchestration/stage/agent-run.ts";
import { realClock } from "../../../src/orchestration/scheduler/index.ts";

const findings = '<sandcastle-findings>{"findings":[]}</sandcastle-findings>';

// An agent that prints its findings block and keeps running: it exits on its own only after `lingerMs`, printing "exited".
function lingeringSandbox(lingerMs: number) {
  return {
    run: async ({
      agent,
      signal,
    }: {
      agent: {
        parseStreamLine: (line: string) => unknown;
      };
      signal: AbortSignal;
    }) => {
      agent.parseStreamLine(findings);
      return new Promise<{ stdout: string }>((resolve, reject) => {
        const exit = setTimeout(() => resolve({ stdout: "exited" }), lingerMs);
        signal.addEventListener("abort", () => {
          clearTimeout(exit);
          reject(new Error("stopped"));
        });
      });
    },
  };
}

// Spec 19: a finder stage ends with one findings block. Each finder role (spec 20 gives security and refactoring their own) ends there, not when its agent exits.
test("a finder session ends on its findings block while its agent keeps running", async () => {
  for (const role of ["testing", "security", "refactoring"] as const) {
    const { result, completion } = await runAgent({
      agent: {
        parseStreamLine: (line: string) => [{ type: "text", text: line }],
      } as never,
      adapter: { streamQuota: false } as never,
      sandbox: lingeringSandbox(5_000) as never,
      prompt: savedPrompt("find"),
      role,
      job: { number: 0 },
      provider: "claude",
      log: "/dev/null",
      signal: new AbortController().signal,
      seen: {},
      clock: realClock,
      completionGraceMs: 10,
    });
    completion.abort();
    assert.equal(result.stdout, findings, role);
  }
});
