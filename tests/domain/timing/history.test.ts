import type { AdultHistory } from "../../../src/adapters/tracker/index.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, issue, scripted } from "../../runner-fixture.ts";
import type { Config } from "../../../src/domain/config/index.ts";
import { withConsole } from "../../capture-console.ts";

const lines = (path: string) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
const history = () =>
  join(mkdtempSync(join(tmpdir(), "toddler-timing-")), "t.jsonl");

test("a run writes picked, stages, a landing wait and landed in order", async () => {
  const path = history();
  const { runner, tracker, forge } = fixture(
    {
      forge: "github",
      landing: "request",
    },
    { timingPath: path },
  );
  tracker.issues = async () => [issue(1)];
  scripted(forge, { "toddler/issue-1": ["none", "waiting", "landed"] }, []);
  await runner.run("main");
  const all = lines(path);
  assert.deepEqual([all[0].event, all.at(-1)!.event], ["run-start", "run-end"]);
  const middle = all.slice(1, -1).filter((line) => line.event !== "scored");
  // The verify of the reviewed head runs alongside the review, so where its two events fall among the review's is not fixed.
  const verifies = middle.filter((line) =>
    String(line.event).startsWith("verify-"),
  );
  assert.deepEqual(
    verifies.map((line) => [line.event, line.on, line.result]),
    [
      ["verify-start", "review", undefined],
      ["verify-end", "review", "passed"],
    ],
  );
  const got = middle.filter(
    (line) => !String(line.event).startsWith("verify-"),
  );
  assert.deepEqual(
    got.map((line) => line.event),
    [
      "picked",
      "stage-start",
      "stage-end",
      "stage-start",
      "stage-end",
      "wait-start",
      "wait-end",
      "landed",
    ],
  );
  for (const line of got) {
    assert.equal(line.issue, 1);
    assert.equal(typeof line.at, "number");
  }
  assert.deepEqual(
    got
      .slice(1, 3)
      .map((line) => [line.role, typeof line.provider, line.model]),
    [
      ["implementation", "string", got[1].model],
      ["implementation", "string", got[1].model],
    ],
  );
  assert.equal(got[3].role, "review");
  assert.equal(got[5].kind, "landing");
  assert.equal(got[6].kind, "landing");
  const ats = middle.map((line) => line.at as number);
  assert.deepEqual(
    ats,
    [...ats].sort((a, b) => a - b),
  );
});

test("a quota wait names its reason and brackets the sleep", async () => {
  const path = history();
  const { runner, quotas, tracker, clock } = fixture(
    {
      forge: "none",
      landing: "request",
    },
    { timingPath: path },
  );
  tracker.issues = async () => [issue(1)];
  let held = true;
  quotas.available = () => !held;
  quotas.sleeps = (provider) =>
    held && provider === "codex"
      ? [{ kind: "condition", model: undefined, reason: "out of quota" }]
      : [];
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    held = false;
    await wait(ms, signal);
  };
  await runner.run("main");
  const got = lines(path).filter((line) =>
    String(line.event).startsWith("wait"),
  );
  assert.deepEqual(
    got.map((line) => line.event),
    ["wait-start", "wait-end"],
  );
  assert.equal(got[0].kind, "quota");
  assert.equal(typeof got[0].reason, "string");
  assert.equal(got[0].issue, 1);
});

test("forge adult issues write opened and closed; files issues write none without a history", async () => {
  for (const issues of ["forge", "files"] as const) {
    const path = history();
    const overrides: Partial<Config> =
      issues === "forge" ? { forge: "github" } : { forge: "none", issues };
    const { runner, tracker, clock } = fixture(overrides, {
      timingPath: path,
    });
    let open = [issue(7, ["toddler", "adult"])];
    tracker.issues = async () => open;
    if (issues === "forge") {
      // A forge answers each adult issue's opened and closed times from its own history.
      const seen = new Map<number, AdultHistory>();
      tracker.adultHistory = async () => {
        for (const item of open)
          if (!seen.has(item.number))
            seen.set(item.number, { number: item.number, opened: clock.now() });
        for (const [number, entry] of seen)
          if (
            entry.closed === undefined &&
            !open.some((i) => i.number === number)
          )
            seen.set(number, { ...entry, closed: clock.now() });
        return [...seen.values()];
      };
    }
    await runner.planning.candidates();
    await runner.planning.candidates();
    open = [];
    // The forge history is read at most every five minutes, so the close is read a little later.
    await clock.wait(5 * 60_000);
    await runner.planning.candidates();
    if (issues === "files") {
      assert.equal(existsSync(path), false);
      continue;
    }
    assert.deepEqual(
      lines(path).map((line) => [line.event, line.issue]),
      [
        ["opened", 7],
        ["closed", 7],
      ],
    );
    // A later run reads the history: a closed adult issue is not opened again.
    open = [issue(7, ["toddler", "adult"])];
    const later = fixture(overrides, { timingPath: path, tracker, clock });
    await later.runner.planning.candidates();
    assert.equal(lines(path).length, 2);
  }
});

test("an issue held for quota while other work runs still gets a wait span", async () => {
  const path = history();
  let held = false;
  let working = () => 0;
  const { runner, quotas, tracker, clock, fakeStage } = fixture(
    { forge: "none", landing: "request" },
    {
      timingPath: path,
      // While a stage runs, the quota poll is always due, so each wait is followed by a fill pass.
      scheduler: { nextPollAt: () => (working() ? Date.now() : undefined) },
    },
  );
  working = () => runner.activity.working.length;
  // Both issues may run side by side, so only quota can hold the second.
  const parallel = (number: number) =>
    issue(number, ["toddler", "parallel-safe"]);
  tracker.issues = async () => [parallel(1)];
  const reading = quotas.reading;
  let polled = false;
  let release = () => {};
  const impl = fakeStage.impl;
  fakeStage.impl = async (...args) => {
    if (args[0].number === 1 && !held) {
      // Issue 1 is running; issue 2 appears and finds no provider with quota.
      held = true;
      tracker.issues = async () => [parallel(1), parallel(2)];
      await new Promise<void>((resolve) => (release = resolve));
    }
    return impl(...args);
  };
  // A provider with no reading has no quota to hand out.
  quotas.reading = (provider) =>
    held ? (undefined as never) : reading(provider);
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    if (held && runner.activity.working.length) {
      // The second wait follows a fill pass that ran while issue 1 was still running: quota returns and issue 1 finishes.
      if (polled) {
        held = false;
        release();
      }
      polled = true;
    }
    await wait(ms, signal);
  };
  await runner.run("main");
  const got = lines(path).filter((line) =>
    String(line.event).startsWith("wait"),
  );
  assert.deepEqual(
    got.map((line) => [line.event, line.issue, line.kind]),
    [
      ["wait-start", 2, "quota"],
      ["wait-end", 2, "quota"],
    ],
  );
  assert.equal(typeof got[0].reason, "string");
});

test("a write failure is logged and the run carries on", async () => {
  const dir = mkdtempSync(join(tmpdir(), "toddler-timing-"));
  const blocked = join(dir, "file");
  writeFileSync(blocked, "");
  const { runner, state, tracker } = fixture(
    {
      forge: "none",
      landing: "request",
    },
    { timingPath: join(blocked, "t.jsonl") },
  );
  tracker.issues = async () => [issue(1)];
  const { lines: errors } = await withConsole("error", () =>
    runner.run("main"),
  );
  assert.equal(state.jobs[1].status, "landed");
  assert.ok(errors.some((line) => line.startsWith("[timing] could not write")));
});
