import test from "node:test";
import assert from "node:assert/strict";
import { elapse, fixture, issue, realStage, report } from "./runner-fixture.ts";
import { Stage } from "../src/stage.ts";
import { defaults } from "../src/config.ts";

const agent = (model: string) => ({
  model,
  buildPrintCommand: () => ({ command: "cli", stdin: "" }),
});
const ok = { exitCode: 0, stdout: "", stderr: "" };
const never = () => new Promise<never>(() => {});

// A sandbox whose `hang` hook decides, per exec or implementation run, whether it hangs.
function setup(hooks: {
  exec?: (command: string) => Promise<typeof ok> | undefined;
  run?: (signal: AbortSignal) => Promise<{ stdout: string }> | undefined;
}) {
  const { runner, state, quotas } = fixture();
  runner.tracker.issues = async () => [issue(1)];
  // As the real quotas do: an interrupt aborts every held reservation.
  Object.assign(quotas, {
    stop: () =>
      (
        quotas as { onStop?: (p: string, m?: string, r?: string) => void }
      ).onStop?.("codex", undefined, "runner interrupted"),
  });
  const prompts: string[] = [];
  let closed = 0;
  realStage(runner, {
    codex: agent,
    claudeCode: agent,
    createSandbox: async ({ branch }: { branch: string }) => ({
      worktreePath: `/fixture/${branch}`,
      close: async () => (closed++, {}),
      exec: async (command: string) => hooks.exec?.(command) ?? ok,
      run: async ({
        name,
        prompt,
        signal,
      }: {
        name: string;
        prompt: string;
        signal: AbortSignal;
      }) => {
        if (name.endsWith("review")) return { stdout: report() };
        prompts.push(prompt);
        return (await hooks.run?.(signal)) ?? { stdout: "done" };
      },
    }),
  });
  return { runner, state, quotas, prompts, closed: () => closed };
}

test("a hung verify is killed at 1 h and goes back with `ran past 1 h`", async () => {
  let hung = true;
  const { runner, state, prompts, closed } = setup({
    exec: (command) => {
      if (command !== "make check" || !hung) return;
      hung = false;
      setImmediate(() => elapse(60));
      return never();
    },
  });
  await runner.run("main");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /verification ran past 1 h: make check/);
  assert.equal(state.jobs[1].status, "approved");
  assert.ok(closed() >= 2);
});

test("a stage past 3 h is stopped, counts one failure and re-runs with the smaller-steps note", async () => {
  let hung = true;
  const { runner, state, prompts } = setup({
    run: (signal) => {
      if (!hung) return;
      hung = false;
      setImmediate(() => elapse(180));
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      );
    },
  });
  const counted: number[] = [];
  const failStage = runner.failStage.bind(runner);
  runner.failStage = (job, error) => {
    failStage(job, error);
    counted.push(job.failedStages!);
  };
  await runner.run("main");
  assert.deepEqual(counted, [1]);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /stopped after 3 h[\s\S]*smaller steps/);
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].attention, undefined);
});

test("an interrupt during a hung command ends the run promptly", async () => {
  const { runner, closed } = setup({
    exec: (command) => {
      if (command !== "make check") return;
      setImmediate(() => {
        runner.interrupted = true;
        runner.scheduler.stop();
      });
      return never();
    },
  });
  // No limit ever elapses: only the interrupt can end this.
  await Promise.race([
    runner.run("main"),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("run did not end")), 2000),
    ),
  ]);
  assert.ok(closed() >= 1);
});

test("a hung landing verify fails as a verify with `ran past 1 h`, so a merge fix round follows", async () => {
  const { runner } = fixture();
  realStage(runner, {
    createSandbox: async () => ({
      close: async () => ({}),
      exec: async (command: string) => {
        if (command === "make check") {
          setImmediate(() => elapse(60));
          return never();
        }
        return ok;
      },
    }),
  });
  const stage = runner.stages as Stage;
  const result = await stage.verify({ number: 1 }, "abc");
  assert.equal(result.passed, false);
  assert.match((result as { output: string }).output, /ran past 1 h/);
});

// Landing verifies hang in a sandbox on a `toddler/verify-` branch; stages never do.
function landing(onHang: () => void, issues = [1]) {
  const { runner, state } = fixture({ forge: "none", autoMerge: true });
  runner.tracker.issues = async () => issues.map((n) => issue(n));
  let behind = 1;
  const base = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    if (
      args[0] === "merge-base" &&
      args[2] === "base" &&
      options?.cwd === runner.root &&
      behind-- > 0
    )
      throw Object.assign(new Error("not ancestor"), { code: 1 });
    return base(file, args, options);
  };
  let hung = false;
  realStage(runner, {
    codex: agent,
    claudeCode: agent,
    createSandbox: async ({ branch }: { branch: string }) => ({
      worktreePath: `/fixture/${branch}`,
      close: async () => ({}),
      exec: async (command: string) => {
        if (
          command === "make check" &&
          branch.startsWith("toddler/verify-") &&
          !hung
        ) {
          hung = true;
          setImmediate(onHang);
          return never();
        }
        return ok;
      },
      run: async ({ name }: { name: string }) => ({
        stdout: name.endsWith("review") ? report() : "done",
      }),
    }),
  });
  return { runner, state };
}

test("a hung landing verify becomes a merge fix round and the next landing proceeds", async (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (line: string) => logs.push(String(line)));
  const { runner, state } = landing(() => elapse(60), [1, 2]);
  await runner.run("main");
  assert.equal(state.jobs[1].mergeFixRounds, 1);
  assert.ok(logs.some((line) => line.includes("verify: merge fix round 1")));
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[2].status, "landed");
});

test("an interrupt during a landing verify ends the run without parking the issue", async () => {
  const { runner, state } = landing(() => {
    runner.interrupted = true;
    runner.scheduler.stop();
  });
  await Promise.race([
    runner.run("main"),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("run did not end")), 2000),
    ),
  ]);
  assert.equal(state.jobs[1].attention, undefined);
  assert.notEqual(state.jobs[1].status, "landed");
});

test("the limits default to 60 and 180 minutes", () => {
  assert.equal(defaults.commandTimeoutMinutes, 60);
  assert.equal(defaults.stageTimeoutMinutes, 180);
});
