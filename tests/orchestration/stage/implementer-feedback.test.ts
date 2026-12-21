import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, report } from "../../runner-fixture.ts";
import type { Config } from "../../../src/domain/config/index.ts";
import { withConsole } from "../../capture-console.ts";

// The agent's own mistakes go back to the implementer with a note, then the issue lands.
const mistakes: [string, Partial<Config>, string, RegExp][] = [
  ["uncommitted files", {}, "status", /a\.ts\nb\.ts/],
  ["no commits", {}, "head", /No implementation commits/],
  [
    "a failing formatter",
    { format: "fmt" },
    "fmt",
    /Formatter failed: fmt[\s\S]*fmt broke/,
  ],
  [
    "a failing verify",
    { verify: "make check" },
    "make check",
    /verification failed: make check[\s\S]*not ok 1 - early failure[\s\S]*assertion boom[\s\S]*test\/example.ts:4:2[\s\S]*# fail 1/,
  ],
];
for (const [kind, overrides, breaks, expected] of mistakes)
  test(`${kind} goes back to the implementer with a note and then lands`, async () => {
    let broken = true;
    const commands: string[][] = [];
    const prompts: string[] = [];
    const agent = (model: string) => ({
      model,
      buildPrintCommand: () => ({ command: "cli", stdin: "" }),
    });
    const { runner, state, tracker } = fixture(overrides, {
      git:
        (next) =>
        async (file, args = [], options) => {
          commands.push(args);
          if (breaks === "status" && broken && args[0] === "status")
            return " M a.ts\n?? b.ts".trim(); // the real command trims stdout
          if (breaks === "head" && broken && args.join() === "rev-parse,HEAD")
            return "base";
          return next(file, args, options);
        },
      sandcastle: {
        codex: agent,
        claudeCode: agent,
        createSandbox: async ({ branch }: { branch: string }) => ({
          worktreePath: `/fixture/${branch}`,
          close: async () => ({}),
          exec: async (command: string) =>
            broken && command === breaks
              ? {
                  exitCode: 1,
                  stdout: "",
                  stderr:
                    command === "fmt"
                      ? "fmt broke"
                      : [
                          "not ok 1 - early failure",
                          "  ---",
                          "  error: assertion boom",
                          "  at: test/example.ts:4:2",
                          "  ...",
                          ...Array.from(
                            { length: 3000 },
                            (_, i) => `ok ${i + 2} - passed`,
                          ),
                          "# fail 1",
                        ].join("\n"),
                }
              : { exitCode: 0, stdout: "", stderr: "" },
          run: async ({ name, prompt }: { name: string; prompt: string }) => {
            if (!name.endsWith("review")) {
              prompts.push(prompt);
              // The next implementation stage fixes it.
              if (prompts.length > 1) broken = false;
            }
            return { stdout: name.endsWith("review") ? report() : "done" };
          },
        }),
      },
    });
    tracker.issues = async () => [issue(1)];
    await runner.run("main");
    assert.equal(prompts.length, 2);
    assert.doesNotMatch(prompts[0], expected);
    assert.match(prompts[1], expected);
    assert.equal(state.jobs[1].status, "approved");
    assert.equal(state.jobs[1].attention, undefined);
    // A landed stage resets the budget; the failure was counted before that.
    assert.equal(state.jobs[1].failedStages, 0);
    // The host never staged what the agent left behind.
    assert.ok(!commands.some((args) => args[0] === "add"));
  });

test("each agent mistake counts toward failedStages and the cap needs attention", async () => {
  let runs = 0;
  const agent = (model: string) => ({
    model,
    buildPrintCommand: () => ({ command: "cli", stdin: "" }),
  });
  const { runner, state, tracker } = fixture(
    {},
    {
      git:
        (next) =>
        async (file, args = [], options) =>
          args[0] === "status" ? " M a.ts" : next(file, args, options),
      sandcastle: {
        codex: agent,
        claudeCode: agent,
        createSandbox: async ({ branch }: { branch: string }) => ({
          worktreePath: `/fixture/${branch}`,
          close: async () => ({}),
          exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
          run: async () => {
            runs++;
            return { stdout: "done" };
          },
        }),
      },
    },
  );
  tracker.issues = async () => [issue(1)];
  const { lines: output } = await withConsole("error", () =>
    runner.run("main"),
  );
  assert.match(
    output.join("\n"),
    /\[issue #1\] needs attention \(stage-failed\): implementation left uncommitted files/,
  );
  assert.doesNotMatch(output.join("\n"), /paused/);
  assert.equal(runs, runner.config.maxFailedStages);
  assert.equal(state.jobs[1].failedStages, runner.config.maxFailedStages);
  assert.equal(state.jobs[1].attention?.reason, "stage-failed");
});

const agent = (model: string) => ({
  model,
  buildPrintCommand: () => ({ command: "cli", stdin: "" }),
});

// Verify passes after implementation and fails once after review on the same head.
for (const verdict of ["approved", "changes_requested", "unparseable"] as const)
  test(`a verify failing after a ${verdict} review goes back to the implementer and counts one stage failure`, async () => {
    const { runner, state, stage, tracker } = fixture(
      { verify: "make check" },
      {
        sandcastle: {
          codex: agent,
          claudeCode: agent,
          createSandbox: async ({ branch }: { branch: string }) => ({
            worktreePath: `/fixture/${branch}`,
            close: async () => ({}),
            exec: async (command: string) =>
              command === "make check" && ++verifies === 2
                ? { exitCode: 1, stdout: "", stderr: "not ok 1 - flaky boom" }
                : { exitCode: 0, stdout: "", stderr: "" },
            run: async ({ name, prompt }: { name: string; prompt: string }) => {
              if (!name.endsWith("review")) {
                prompts.push(prompt);
                return { stdout: "done" };
              }
              return {
                stdout:
                  ++reviews > 1
                    ? report()
                    : verdict === "unparseable"
                      ? "no report"
                      : report(verdict),
              };
            },
          }),
        },
      },
    );
    tracker.issues = async () => [issue(1)];
    const prompts: string[] = [];
    let verifies = 0;
    let reviews = 0;
    await runner.run("main");
    assert.equal(state.jobs[1].status, "approved");
    assert.equal(prompts.length, 2);
    assert.match(
      prompts[1],
      /passed on this same head after implementation and failed after review[\s\S]*flaky boom/,
    );
    if (verdict === "changes_requested")
      assert.match(prompts[1], /Resolve these review findings/);
    assert.equal(state.jobs[1].reviewRounds, 0);
    assert.equal(state.jobs[1].failedStages, 0); // the second review ended with a verdict
  });

test("a verify that keeps failing after review needs attention at maxFailedStages with its output", async () => {
  const { runner, state, stage, tracker } = fixture(
    { verify: "make check" },
    {
      sandcastle: {
        codex: agent,
        claudeCode: agent,
        createSandbox: async ({ branch }: { branch: string }) => ({
          worktreePath: `/fixture/${branch}`,
          close: async () => ({}),
          // Implementation verifies pass (odd calls); review verifies fail (even calls).
          exec: async (command: string) =>
            command === "make check" && ++verifies % 2 === 0
              ? { exitCode: 1, stdout: "", stderr: "not ok 1 - flaky boom" }
              : { exitCode: 0, stdout: "", stderr: "" },
          run: async ({ name }: { name: string }) => ({
            stdout: name.endsWith("review") ? report() : "done",
          }),
        }),
      },
    },
  );
  tracker.issues = async () => [issue(1)];
  let verifies = 0;
  await runner.run("main");
  assert.equal(state.jobs[1].attention?.reason, "stage-failed");
  assert.match(state.jobs[1].attention?.detail ?? "", /flaky boom/);
  assert.equal(state.jobs[1].failedStages, runner.config.maxFailedStages);
  assert.equal(state.jobs[1].reviewRounds, 0);
});

// Failing-then-passing tests must not accumulate: a review verdict resets the count.
for (const verdict of ["changes_requested", "approved"] as const)
  test(`a ${verdict} review resets failedStages, so failures on either side of it do not park the issue`, async () => {
    const { runner, state, stage, tracker } = fixture(
      { verify: "make check" },
      {
        sandcastle: {
          codex: agent,
          claudeCode: agent,
          createSandbox: async ({ branch }: { branch: string }) => ({
            worktreePath: `/fixture/${branch}`,
            close: async () => ({}),
            // Review verifies are the even calls: n fail, one passes, n fail, one passes.
            exec: async (command: string) => {
              if (command !== "make check")
                return { exitCode: 0, stdout: "", stderr: "" };
              const review = ++verifies / 2;
              const failing =
                verifies % 2 === 0 && review !== n + 1 && review !== 2 * n + 2;
              return failing
                ? { exitCode: 1, stdout: "", stderr: "not ok 1 - flaky boom" }
                : { exitCode: 0, stdout: "", stderr: "" };
            },
            run: async ({ name }: { name: string }) => {
              if (!name.endsWith("review")) return { stdout: "done" };
              return {
                stdout: ++reviews === n + 1 ? report(verdict) : report(),
              };
            },
          }),
        },
      },
    );
    tracker.issues = async () => [issue(1)];
    const n = runner.config.maxFailedStages - 1;
    let verifies = 0;
    let reviews = 0;
    await runner.run("main");
    assert.equal(state.jobs[1].attention, undefined);
    assert.equal(state.jobs[1].status, "approved");
  });
