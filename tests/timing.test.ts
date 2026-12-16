import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Timing } from "../src/timing.ts";
import { fixture, issue, scripted } from "./runner-fixture.ts";

const lines = (path: string) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
const history = () =>
  join(mkdtempSync(join(tmpdir(), "toddler-timing-")), "t.jsonl");

test("a run writes picked, stages, a landing wait and landed in order", async () => {
  const path = history();
  const { runner } = fixture({ forge: "github", landing: "request" });
  runner.timing = new Timing(path, () => runner.clock.now());
  runner.tracker.issues = async () => [issue(1)];
  scripted(runner, { "toddler/issue-1": ["none", "waiting", "landed"] }, []);
  await runner.run("main");
  const all = lines(path);
  assert.deepEqual([all[0].event, all.at(-1)!.event], ["run-start", "run-end"]);
  const got = all.slice(1, -1).filter((line) => line.event !== "scored");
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
  const ats = got.map((line) => line.at as number);
  assert.deepEqual(
    ats,
    [...ats].sort((a, b) => a - b),
  );
});

test("a quota wait names its reason and brackets the sleep", async () => {
  const path = history();
  const { runner, quotas } = fixture({ forge: "none", landing: "request" });
  runner.timing = new Timing(path, () => runner.clock.now());
  runner.tracker.issues = async () => [issue(1)];
  let held = true;
  quotas.available = () => !held;
  quotas.stops = ((provider: string) =>
    held && provider === "codex"
      ? [{ kind: "stop", model: undefined, reason: "out of quota" }]
      : []) as never;
  const wait = runner.clock.wait;
  runner.scheduler.clock = {
    ...runner.clock,
    wait: async (ms, signal) => {
      held = false;
      await wait(ms, signal);
    },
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
    const { runner } = fixture(
      issues === "forge" ? { forge: "github" } : { forge: "none", issues },
    );
    runner.timing = new Timing(path, () => runner.clock.now());
    let open = [issue(7, ["toddler", "adult"])];
    runner.tracker.issues = async () => open;
    await runner.candidates();
    await runner.candidates();
    open = [];
    await runner.candidates();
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
    runner.timing = new Timing(path);
    (runner as unknown as { adults?: unknown }).adults = undefined;
    await runner.candidates();
    assert.equal(lines(path).length, 2);
  }
});

test("an issue held for quota while other work runs still gets a wait span", () => {
  const path = history();
  const { runner } = fixture({ forge: "none" });
  runner.timing = new Timing(path, () => runner.clock.now());
  const inner = runner as unknown as {
    heldIssues: number[];
    working: Map<number, unknown>;
    syncQuotaSpans(): void;
  };
  // Issue 1 is running, issue 2 is held for quota.
  inner.working.set(1, { issue: issue(1), provider: "codex" });
  inner.heldIssues = [2];
  inner.syncQuotaSpans();
  inner.syncQuotaSpans();
  // A later fill hands issue 2 a reservation: the span ends.
  inner.heldIssues = [];
  inner.syncQuotaSpans();
  const got = lines(path);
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
  const { runner, state } = fixture({ forge: "none", landing: "request" });
  runner.timing = new Timing(join(blocked, "t.jsonl"));
  runner.tracker.issues = async () => [issue(1)];
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    await runner.run("main");
  } finally {
    console.error = original;
  }
  assert.equal(state.jobs[1].status, "landed");
  assert.ok(errors.some((line) => line.startsWith("[timing] could not write")));
});
