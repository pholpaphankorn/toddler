import { issueOneBranch } from "../landing/fixture.ts";
import { turn } from "../../runner-fixture.ts";

import { fixture, config, usage, issue } from "../../runner-fixture.ts";

import test from "node:test";
import assert from "node:assert/strict";

import { Quotas } from "../../../src/domain/quota/index.ts";

import { sharedUsage } from "../../../src/domain/quota/reading.ts";
import { MachineStore } from "../../../src/infrastructure/utils/index.ts";

import { mkdtempSync } from "node:fs";
import "../../../src/adapters/providers/index.ts";

import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Config,
  type Provider,
} from "../../../src/domain/config/index.ts";

test("limit lines on a failed stage put the provider to sleep and put the job back to ready without a round or attention", async () => {
  const configured = { ...config, providers: ["codex"] as Provider[] };
  const quotas = new Quotas(configured, async () => usage(50));
  const agent = (model: string) => ({
    model,
    buildPrintCommand: () => ({ command: "cli", stdin: "" }),
  });
  const sandcastle = {
    codex: agent,
    claudeCode: agent,
    createSandbox: async () => ({
      worktreePath: "/fixture",
      close: async () => ({}),
      exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      run: async (options: {
        logging: { onAgentStreamEvent: (event: unknown) => void };
      }) => {
        const message = "You’ve hit your usage limit. Try again later.";
        for (const line of [
          { type: "error", message },
          { type: "turn.failed", error: { message } },
        ])
          options.logging.onAgentStreamEvent({
            type: "raw",
            line: JSON.stringify(line),
          });
        throw new Error(`codex exited with code 1:\n${message}`);
      },
    }),
  };
  const { runner, state, tracker, interrupt, clock } = fixture(configured, {
    quotas,
    git: issueOneBranch,
    sandcastle,
  });
  tracker.issues = async () => [issue(1)];
  const waits: number[] = [];
  clock.now = () => 1_000_000;
  clock.wait = async (ms) => {
    // A stage in flight only yields; the sleep once it is back to ready ends the run.
    if (runner.activity.working.length) {
      await turn();
      return;
    }
    waits.push(ms);
    interrupt();
  };
  await runner.run("main");
  assert.equal(state.jobs[1].status, "implementation");
  assert.equal(state.jobs[1].reviewRounds, 0);
  assert.equal(state.jobs[1].mergeFixRounds, 0);
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(quotas.available("codex"), false);
  assert.deepEqual(waits, [30 * 60_000]);
});

// Codex exits 1 at once with no limit line, as it does once its limit is reached; usage is read through the shared store.
function silentCodexExit(
  allowed: (reads: number) => boolean,
  overrides: Partial<Config> = {},
) {
  const configured = {
    ...config,
    providers: ["codex"] as Provider[],
    ...overrides,
  };
  const store = new MachineStore({
    dir: mkdtempSync(join(tmpdir(), "quota-")),
    pids: { startTime: async () => "t" },
  });
  let reads = 0;
  const quotas = new Quotas(
    configured,
    sharedUsage(store, async () => ({
      ...usage(50),
      allowed: allowed(++reads),
    })),
  );
  const agent = (model: string) => ({
    model,
    buildPrintCommand: () => ({ command: "cli", stdin: "" }),
  });
  let stages = 0;
  const { runner, state, tracker, interrupt, clock } = fixture(configured, {
    quotas,
    git: issueOneBranch,
    sandcastle: {
      codex: agent,
      claudeCode: agent,
      createSandbox: async () => ({
        worktreePath: "/fixture",
        close: async () => ({}),
        exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
        run: async () => {
          stages++;
          throw new Error(
            "codex exited with code 1:\nReading prompt from stdin...\n",
          );
        },
      }),
    },
  });
  tracker.issues = async () => [issue(1)];
  const waits: number[] = [];
  clock.now = () => 1_000_000;
  clock.wait = async (ms) => {
    if (runner.activity.working.length) {
      await turn();
      return;
    }
    waits.push(ms);
    interrupt();
  };
  return {
    runner,
    state,
    quotas,
    waits,
    reads: () => reads,
    stages: () => stages,
  };
}

test("a Codex exit with no limit line puts Codex to sleep on a reading taken after the stage started, without counting a failed stage", async () => {
  // The run's first reading allows usage; Codex reaches its limit before the stage, and later readings say so.
  const run = silentCodexExit((reads) => reads === 1);
  await run.runner.run("main");
  assert.equal(run.stages(), 1);
  assert.equal(run.reads(), 2);
  assert.equal(run.state.jobs[1].attention, undefined);
  assert.equal(run.state.jobs[1].failedStages ?? 0, 0);
  assert.equal(run.state.jobs[1].status, "implementation");
  assert.equal(run.quotas.available("codex"), false);
  assert.match(
    run.quotas.sleeps("codex")[0].reason,
    /ordinary usage not allowed/,
  );
  assert.equal(run.waits.length, 1);
});

test("an agent exit with no limit line still counts a failed stage when a reading taken after it allows usage", async () => {
  const run = silentCodexExit(() => true, { maxFailedStages: 2 });
  await run.runner.run("main");
  assert.equal(run.stages(), 2);
  // One read at the start, then one per failed stage; the reading cached at the start never judges a failure.
  assert.equal(run.reads(), 3);
  assert.equal(run.state.jobs[1].attention?.reason, "stage-failed");
  assert.match(
    run.state.jobs[1].attention!.detail,
    /Reading prompt from stdin/,
  );
  assert.equal(run.quotas.available("codex"), true);
});

test("a model-scoped limit hands the next stage to the second model without counting a failed stage", async () => {
  const configured = {
    ...config,
    providers: ["claude"] as Provider[],
    roles: {
      ...config.roles,
      ...config.roles,
      implementation: {
        ...config.roles.implementation,
        models: {
          ...config.roles.implementation.models,
          claude: ["claude-opus-x", "claude-sonnet-x"],
        },
      },
    },
  };
  const used: string[] = [];
  let current = "";
  const agent = (model: string) => {
    current = model;
    return { model, buildPrintCommand: () => ({ command: "cli", stdin: "" }) };
  };
  const { runner, state, tracker, interrupt, clock } = fixture(configured, {
    quotas: new Quotas(configured, async () => usage(50)),
    git: issueOneBranch,
    sandcastle: {
      codex: agent,
      claudeCode: agent,
      createSandbox: async () => ({
        worktreePath: "/fixture",
        close: async () => ({}),
        exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
        run: async (options: {
          logging: { onAgentStreamEvent: (event: unknown) => void };
        }) => {
          used.push(current);
          if (used.length === 1)
            options.logging.onAgentStreamEvent({
              type: "raw",
              line: JSON.stringify({
                api_error: "usage_limit_reached",
                api_error_params: {
                  rate_limit_info: { rateLimitType: "seven_day_opus" },
                },
              }),
            });
          else interrupt();
          throw new Error("claude exited with code 1");
        },
      }),
    },
  });
  tracker.issues = async () => [issue(1)];
  clock.now = () => 1_000_000;
  clock.wait = async () => {
    if (runner.activity.working.length) await turn();
    else interrupt();
  };
  await runner.run("main");
  assert.deepEqual(used, ["claude-opus-x", "claude-sonnet-x"]);
  assert.equal(state.jobs[1].failedStages ?? 0, 0);
  assert.equal(state.jobs[1].attention, undefined);
});
