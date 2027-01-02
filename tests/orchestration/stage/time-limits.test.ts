import test from "node:test";
import assert from "node:assert/strict";
import { elapse, fixture, issue, report } from "../../runner-fixture.ts";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Stage } from "../../../src/orchestration/stage/index.ts";
import { defaults } from "../../../src/domain/config/index.ts";

const agent = (model: string) => ({
  model,
  buildPrintCommand: () => ({ command: "cli", stdin: "" }),
});
const ok = { exitCode: 0, stdout: "", stderr: "" };
const never = () => new Promise<never>(() => {});

// A sandbox whose `hang` hook decides, per exec or implementation run, whether it hangs.
function setup(
  hooks: {
    exec?: (
      command: string,
      options?: { onLine?: (line: string) => void },
    ) => Promise<typeof ok> | undefined;
    run?: (signal: AbortSignal) => Promise<{ stdout: string }> | undefined;
  },
  root?: string,
  raw = false,
) {
  // The failure count each stage failure leaves on issue 1, read from the state as it is saved.
  const counted: number[] = [];
  let jobs: () => Record<number, { failedStages?: number }> = () => ({});
  const { runner, state, quotas, tracker, interrupt } = fixture(
    { format: "make check" },
    {
      root: root,
      save: () => {
        const failed = jobs()[1]?.failedStages;
        if (failed && failed !== counted.at(-1)) counted.push(failed);
      },
      sandcastle: {
        raw,
        codex: agent,
        claudeCode: agent,
        createSandbox: async ({ branch }: { branch: string }) => ({
          worktreePath: `/fixture/${branch}`,
          close: async () => (closed++, {}),
          exec: async (
            command: string,
            options?: { onLine?: (line: string) => void },
          ) => hooks.exec?.(command, options) ?? ok,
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
      },
    },
  );
  jobs = () => state.jobs;
  tracker.issues = async () => [issue(1)];
  // As the real quotas do: an interrupt aborts every held reservation.
  Object.assign(quotas, {
    stop: () => {
      const { onSleep } = quotas as {
        onSleep?: (p: string, m?: string, r?: string) => void;
      };
      for (const provider of ["codex", "claude"])
        onSleep?.(provider, undefined, "runner interrupted");
    },
  });
  const prompts: string[] = [];
  let closed = 0;
  return {
    runner,
    state,
    quotas,
    interrupt,
    prompts,
    counted,
    closed: () => closed,
  };
}

test("a hung format is killed at 1 h and goes back with `ran past 1 h`", async () => {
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
  assert.match(
    prompts[1],
    /make check[\s\S]*ran past 1 h|ran past 1 h[\s\S]*make check/,
  );
  assert.equal(state.jobs[1].status, "approved");
  assert.ok(closed() >= 2);
});

test("a stage past 3 h is stopped, counts one failure and re-runs with the smaller-steps note", async () => {
  let hung = true;
  const { runner, state, prompts, counted } = setup({
    run: (signal) => {
      if (!hung) return;
      hung = false;
      setImmediate(() => elapse(180));
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      );
    },
  });
  await runner.run("main");
  assert.deepEqual(counted, [1]);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /stopped after 3 h[\s\S]*smaller steps/);
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].attention, undefined);
});

test("an interrupt during a hung command ends the run promptly", async () => {
  const { runner, closed, interrupt } = setup({
    exec: (command) => {
      if (command !== "make check") return;
      setImmediate(() => {
        interrupt();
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

// A command that prints without end: lines go to onLine until the host stops listening.
const flood = (options?: { onLine?: (line: string) => void }) =>
  new Promise<typeof ok>((resolve) => {
    const line = "x".repeat(1023);
    let n = 0;
    const pump = () => {
      for (let i = 0; i < 5000; i++) options?.onLine?.(`${n++} ${line}`);
      if (n < 200_000) setImmediate(pump);
      else resolve(ok);
    };
    pump();
  });

test("the limits default to 60 and 180 minutes", () => {
  assert.equal(defaults.commandTimeoutMinutes, 60);
  assert.equal(defaults.stageTimeoutMinutes, 180);
});

test("a format that prints without end is stopped at 50 MB and goes back with the tail", async () => {
  let flooding = true;
  const root = mkdtempSync(join(tmpdir(), "toddler-flood-"));
  const { runner, state, prompts, counted } = setup(
    {
      exec: (command, options) => {
        if (command !== "make check" || !flooding) return;
        flooding = false;
        return flood(options);
      },
    },
    root,
  );
  const started = Date.now();
  await runner.run("main");
  assert.deepEqual(counted, [1]);
  assert.equal(prompts.length, 2);
  assert.match(
    prompts[1],
    /printed over 50 MB[\s\S]*make check|make check[\s\S]*printed over 50 MB/,
  );
  assert.match(prompts[1], /\d+ x{100}/);
  assert.equal(state.jobs[1].status, "approved");
  // The stage log holds the output up to the cap, and not much past it.
  const dir = join(root, ".sandcastle/logs");
  const sizes = readdirSync(dir)
    .filter((name) => name.startsWith("issue-1-"))
    .map((name) => statSync(join(dir, name)))
    .filter((stat) => stat.mtimeMs >= started - 1000)
    .map((stat) => stat.size);
  const cap = 50 * 1024 * 1024;
  assert.ok(sizes.some((size) => size >= cap && size < cap + 4096));
  rmSync(root, { recursive: true, force: true });
});

test("a command that floods stderr is stopped too: stderr is folded into stdout", async () => {
  let flooding = true;
  const { runner, prompts } = setup(
    {
      // Like sandcastle: only stdout reaches onLine, so only a folded stderr is seen.
      exec: (command, options) => {
        if (command !== "exec 2>&1; make check" || !flooding) return;
        flooding = false;
        return flood(options);
      },
    },
    undefined,
    true,
  );
  await runner.run("main");
  assert.match(prompts[1], /printed over 50 MB/);
});
