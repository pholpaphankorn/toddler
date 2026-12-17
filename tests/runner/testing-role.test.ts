import test from "node:test";
import assert from "node:assert/strict";
import { fixture, realStage } from "../runner-fixture.ts";
import {
  charters,
  checkTestingRules,
  finderPrompt,
  parseCharter,
  REPRODUCE_THEN_PASS,
} from "../../src/runner/prompts.ts";

const finding = (title: string, acceptance = [REPRODUCE_THEN_PASS]) => ({
  title,
  kind: "bug",
  severity: "low",
  fingerprint: { role: "testing", rule: "r", file: "a.ts", symbol: title },
  steps: ["run it"],
  expected: { path: "a.ts", quote: "export const ok = true;" },
  actual: "not ok",
  environment: { commit: "c", node: "n", git: "g", macos: "m" },
  evidence: "output",
  acceptance,
  handsOn: false,
  adult: false,
  askBefore: "none",
  repro: "false",
});
const report = (charter: string, ...findings: object[]) =>
  `Charter: ${charter}\n<sandcastle-findings>${JSON.stringify({ findings })}</sandcastle-findings>`;

// Runs one finder session through the real stage; the fake agent edits and commits, and answers with `answer`.
async function session(answer: string, setup?: (runner: never) => void) {
  const { runner, events, tracked, track } = {
    ...fixture({ loops: ["testing"] }),
    tracked: [] as Promise<void>[],
    track: (_: Promise<void>) => {},
  };
  const promises: Promise<void>[] = [];
  const prompts: string[] = [];
  setup?.(runner as never);
  realStage(runner, {
    codex: (model: string) => ({
      model,
      buildPrintCommand: () => ({ command: "cli", stdin: "" }),
    }),
    claudeCode: (model: string) => ({
      model,
      buildPrintCommand: () => ({ command: "cli", stdin: "" }),
    }),
    createSandbox: async (options: { branch: string }) => ({
      worktreePath: `/fixture/${options.branch}`,
      close: async () => ({}),
      exec: async (command: string) => ({
        exitCode: command.includes("false") ? 1 : 0,
        stdout: "",
        stderr: "",
      }),
      run: async (run: { prompt: string }) => {
        prompts.push(run.prompt);
        return { stdout: answer };
      },
    }),
  });
  void tracked;
  void track;
  await runner.fill("main", (p) => void promises.push(p));
  await Promise.all(promises);
  return { runner, events, prompts };
}

test("the prompt makes the session run the suite first and file only a red-base issue when red", () => {
  const prompt = finderPrompt("main", "abc");
  assert.ok(
    prompt.indexOf("running the test suite on the base branch") <
      prompt.indexOf("pick one charter"),
  );
  assert.match(prompt, /exactly one finding about the red base and stop/);
});

test("the prompt lists the charters in order", () => {
  const prompt = finderPrompt("main", "abc");
  const at = charters.map((c) => prompt.indexOf(c));
  assert.deepEqual(
    at,
    [...at].sort((a, b) => a - b),
  );
  assert.ok(at.every((i) => i >= 0));
});

test("the prompt demands the reproduce sentence, the quote, adult and the decision shape, and no code", () => {
  const prompt = finderPrompt("main", "abc", "2026-12-16T00:00:00Z");
  assert.ok(prompt.includes(`reads exactly: "${REPRODUCE_THEN_PASS}"`));
  assert.match(prompt, /exact base line its expected behaviour rests on/);
  assert.match(prompt, /or says none exists/);
  assert.match(prompt, /adult when a person must do it/);
  assert.match(prompt, /question, the options and your recommendation/);
  assert.match(prompt, /Write no code, create no branch and commit nothing/);
  assert.match(prompt, /last session ran at 2026-12-16/);
});

test("parseCharter finds the Charter line anywhere", () => {
  assert.equal(parseCharter(`Charter: ${charters[0]}\nx`), charters[0]);
  assert.equal(parseCharter("charter: Red base\nx"), "red base");
  assert.equal(
    parseCharter(`\nThe base is green.\n**Charter:** ${charters[0]}\nx`),
    charters[0],
  );
  assert.equal(parseCharter("x\nCharter: red base"), "red base");
  assert.equal(parseCharter("Charter: made up"), undefined);
});

test("checkTestingRules keeps one red-base finding and drops bugs without the reproduce sentence", () => {
  const f = (t: string, a?: string[]) => finding(t, a) as never;
  assert.equal(checkTestingRules("red base", [f("a"), f("b")]).kept.length, 1);
  const { kept, dropped } = checkTestingRules(charters[1], [
    f("a"),
    f("b", ["it works"]),
  ]);
  assert.deepEqual(
    kept.map((k) => k.title),
    ["a"],
  );
  assert.equal(dropped, 1);
});

test("a session through the runner records its charter and findings, and saves when it ran", async () => {
  const { runner, prompts } = await session(
    report(charters[0], finding("one")),
  );
  assert.equal(runner.charter, charters[0]);
  assert.deepEqual(
    runner.found.map((f) => f.title),
    ["one"],
  );
  assert.equal(runner.found[0].acceptance[0], REPRODUCE_THEN_PASS);
  assert.equal(runner.found[0].expected.quote, "export const ok = true;");
  assert.match(prompts[0], /No earlier session is known/);
  assert.ok(runner.state.lastFinderSession);
});

test("a charter line after prose is still read, so the session time is saved and a red base is capped", async () => {
  const prose = (r: string) => `\nThe base suite is green.\n${r}`;
  const ok = await session(prose(report(charters[1], finding("one"))));
  assert.equal(ok.runner.charter, charters[1]);
  assert.ok(ok.runner.state.lastFinderSession);
  const red = await session(
    prose(report("red base", finding("a"), finding("b"))),
  );
  assert.equal(red.runner.found.length, 1);
});

test("the next session's prompt carries the saved time of the last one", async () => {
  const { prompts } = await session(report(charters[2]), (runner) => {
    (
      runner as { state: { lastFinderSession?: string } }
    ).state.lastFinderSession = "2026-12-16T00:00:00.000Z";
  });
  assert.match(prompts[0], /last session ran at 2026-12-16T00:00:00.000Z/);
  assert.doesNotMatch(prompts[0], /No earlier session/);
});

test("a red base yields one issue and no charter, however many the agent writes", async () => {
  const { runner } = await session(
    report("red base", finding("red base"), finding("other")),
  );
  assert.equal(runner.charter, "red base");
  assert.deepEqual(
    runner.found.map((f) => f.title),
    ["red base"],
  );
});

test("a bug without the reproduce sentence first is dropped and counted", async () => {
  const { runner } = await session(
    report(charters[1], finding("bad", ["it works"]), finding("good")),
  );
  assert.deepEqual(
    runner.found.map((f) => f.title),
    ["good"],
  );
  assert.equal(runner.state.droppedFindings, 1);
});

test("a non-bug finding without the reproduce sentence first is dropped too", async () => {
  const other = (t: string, a?: string[]) => ({
    ...finding(t, a),
    kind: "improvement",
  });
  const { runner } = await session(
    report(charters[1], other("bad", ["it works"]), other("good")),
  );
  assert.deepEqual(
    runner.found.map((f) => f.title),
    ["good"],
  );
});

test("a red-base session does not save its time", async () => {
  const { runner } = await session(report("red base", finding("red base")));
  assert.equal(runner.state.lastFinderSession, undefined);
});

test("the saved time is when the session started", async () => {
  const { runner } = await session(report(charters[0], finding("one")));
  assert.ok(
    (runner.state.lastFinderSession ?? "z") <=
      new Date(runner.clock.now()).toISOString(),
  );
});

test("a session never moves, resets or pushes the base branch", async () => {
  const { events } = await session(report(charters[0], finding("one")));
  assert.ok(
    !events.some(
      (e) =>
        ["update-ref", "reset", "push", "merge"].includes(e[1]) ||
        (e[1] === "branch" && e.includes("main")),
    ),
  );
});
