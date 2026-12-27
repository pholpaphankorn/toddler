import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { AdultLog, activeTime } from "../../../src/domain/timing/adults.ts";
import { Timing } from "../../../src/domain/timing/history.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { command } from "../../../src/infrastructure/utils/index.ts";
import { StageFailure } from "../../../src/orchestration/stage/errors.ts";
import { fixture, issue, report } from "../../runner-fixture.ts";

const read = (path: string) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, any>);
const temp = () => mkdtempSync(join(tmpdir(), "toddler-history-"));

test("runner scores a picked issue once and stores the rubric", async () => {
  const path = join(temp(), "scores.jsonl");
  const { runner, tracker, forge } = fixture(
    { forge: "none", landing: "request" },
    {
      timingPath: path,
      sandcastle: {
        codex: () => ({
          buildPrintCommand: () => ({
            command: "codex --dangerously-bypass-approvals-and-sandbox",
          }),
        }),
        claudeCode: () => ({
          buildPrintCommand: () => ({
            command: "claude --dangerously-skip-permissions",
          }),
        }),
        createSandbox: async () => ({
          worktreePath: "/fixture/score",
          exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
          close: async () => ({}),
          run: async ({ agent, prompt }: any) => {
            if (prompt.startsWith("Search GitHub")) {
              lookups++;
              return { stdout: "[]" };
            }
            calls++;
            assert.match(
              agent.buildPrintCommand({ prompt }).command,
              /--sandbox read-only|--tools=/,
            );
            return { stdout: response };
          },
        }),
      },
    },
  );
  tracker.issues = async () => [issue(1, ["toddler"])];
  let calls = 0;
  let lookups = 0;
  const response = JSON.stringify({
    similar: [],
    taskType: "fix",
    complexity: 1,
    expectedFiles: 1,
    expectedLines: 2,
    openQuestions: 0,
    riskyAreas: [],
  });
  await runner.run("main");
  assert.equal(calls, 1);
  assert.equal(lookups, 0); // no history to fit analogs on, so no lookup
  assert.equal(
    read(path).find((line) => line.event === "scored")?.score.complexity,
    1,
  );
  const again = fixture(
    { forge: "none", landing: "request" },
    { timingPath: path },
  );
  again.tracker.issues = async () => [issue(1, ["toddler"])];
  again.fakeStage.score = async () => {
    calls++;
    return response;
  };
  await again.runner.run("main");
  assert.equal(calls, 1);
});

test("scoring uses Codex when Claude implements, and skips Claude-only runs", async () => {
  for (const providers of [["claude", "codex"], ["claude"]] as const) {
    const path = join(temp(), "scores.jsonl");
    const { runner, tracker, forge, fakeStage } = fixture(
      {
        forge: "none",
        landing: "request",
        providers: [...providers],
        ranking: "most-remaining",
      },
      { timingPath: path },
    );
    tracker.issues = async () => [issue(1, ["toddler"])];
    let calls = 0;
    fakeStage.score = async (_sha, provider, model, prompt) => {
      if (prompt.startsWith("Search GitHub")) return "[]";
      calls++;
      assert.equal(provider, "codex");
      assert.equal(model, "gpt-5.1-codex-mini");
      return JSON.stringify({
        similar: [],
        taskType: "fix",
        complexity: 1,
        expectedFiles: 1,
        expectedLines: 2,
        openQuestions: 0,
        riskyAreas: [],
      });
    };
    await runner.run("main");
    assert.equal(calls, providers.includes("codex" as never) ? 1 : 0);
    assert.equal(
      read(path).filter((line) => line.event === "scored").length,
      calls,
    );
  }
});

test("a fake run records outcomes, rounds, tokens, the issue as picked, and run lines, all versioned", async () => {
  const path = join(temp(), "t.jsonl");
  const { runner, tracker, fakeStage } = fixture(
    { forge: "none", landing: "request" },
    { timingPath: path },
  );
  tracker.issues = async () => [issue(1, ["toddler"])];
  tracker.lineage = async () => ({ spec: 5, blockers: [2, 3] });
  let reviews = 0;
  fakeStage.impl = async (_job, _provider, role) => ({
    sha: "reviewed",
    stdout:
      role === "review"
        ? report(reviews++ ? "approved" : "changes_requested")
        : "done",
    verification: "",
    ...(role === "implementation" && {
      usage: { inputTokens: 10, outputTokens: 5, contextTokens: 900 },
    }),
  });
  await runner.run("main");
  const got = read(path);
  for (const line of got) assert.equal(line.v, 1);
  assert.equal(got[0].event, "run-start");
  assert.equal(got.at(-1)!.event, "run-end");
  assert.equal(got.at(-1)!.stop, "no-available-issues");

  const picked = got.find((line) => line.event === "picked")!;
  assert.equal(
    picked.issueHash,
    createHash("sha256")
      .update(`Issue 1\0${issue(1).body}`)
      .digest("hex"),
  );
  assert.deepEqual(picked.labels, ["toddler"]);
  assert.equal(picked.spec, 5);
  assert.deepEqual(picked.blockers, [2, 3]);
  assert.equal(picked.baseSha, "base");
  assert.equal(
    picked.version,
    JSON.parse(readFileSync("package.json", "utf8")).version,
  );
  assert.match(String(picked.version), /^\d+\.\d+\.\d+/);

  const ends = got.filter((line) => line.event === "stage-end");
  assert.deepEqual(
    ends.map((line) => [line.role, line.outcome, line.reviewRound]),
    [
      ["implementation", "passed", 0],
      ["review", "changes requested", 1],
      ["implementation", "passed", 1],
      ["review", "approved", 2],
    ],
  );
  assert.equal(ends[0].inputTokens, 10);
  assert.equal(ends[0].outputTokens, 5);
  assert.equal(ends[0].contextTokens, 900);
  assert.equal(ends[1].inputTokens, undefined);
  assert.equal(got.find((line) => line.event === "landed")!.issue, 1);
});

test("a failed stage records its reason, and a merge fix round its number and trigger", async () => {
  const path = join(temp(), "t.jsonl");
  const { runner, state, tracker, forge, fakeStage } = fixture(
    { forge: "none", landing: "request" },
    { timingPath: path },
  );
  tracker.issues = async () => [issue(1)];
  let tries = 0;
  fakeStage.impl = async (_job, _provider, role) => {
    if (role === "implementation" && !tries++)
      throw new StageFailure("boom", undefined, undefined, true);
    return {
      sha: "reviewed",
      stdout: role === "review" ? report() : "done",
      verification: "",
    };
  };
  await runner.run("main");
  const [failed] = read(path).filter((line) => line.event === "stage-end");
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.reason, "boom");
  assert.equal(state.jobs[1].status, "landed");

  const mend = join(temp(), "m.jsonl");
  const second = fixture(
    { forge: "none", landing: "request" },
    { timingPath: mend },
  );
  second.tracker.issues = async () => [issue(1)];
  second.state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    baseSha: "base",
    status: "implementation",
    reviewRounds: 0,
    mergeFixRounds: 2,
    reviewedSha: "reviewed",
    mergeFix: { trigger: "conflict", base: "base" },
  };
  await second.runner.run("main");
  const [round] = read(mend).filter((line) => line.event === "stage-start");
  assert.equal(round.mergeFixRound, 2);
  assert.equal(round.trigger, "conflict");
});

test("a run that sleeps writes sleeping spans with their result", async () => {
  const path = join(temp(), "t.jsonl");
  const { runner, quotas, tracker, clock } = fixture(
    { forge: "none", landing: "request" },
    { timingPath: path },
  );
  tracker.issues = async () => [issue(1)];
  let held = true;
  quotas.available = () => !held;
  quotas.sleeps = ((provider: string) =>
    held && provider === "codex"
      ? [{ kind: "condition", model: undefined, reason: "out of quota" }]
      : []) as never;
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    held = false;
    await wait(ms, signal);
  };
  await runner.run("main");
  const events = read(path).filter((line) =>
    /^(sleeping|offline)/.test(line.event),
  );
  for (const line of events) assert.equal(line.v, 1);
  assert.ok(
    events.every((line) => line.event.startsWith("sleeping")),
    "no offline lines while online",
  );
  assert.deepEqual(
    events.map((line) => [line.event, line.result]),
    events.length
      ? [
          ["sleeping-start", undefined],
          ["sleeping-end", "woke"],
        ]
      : [],
  );
});

const git = (cwd: string, ...args: string[]) =>
  spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: "", GIT_COMMITTER_DATE: "" },
  }).stdout.trim();
// A repository whose issue file history is committed at the given times (epoch seconds).
function adultRepo(steps: [number, string][]) {
  const root = temp();
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "a@b.c");
  git(root, "config", "user.name", "a");
  const file = join(root, ".sandcastle/specs/1-spec/issues/7-adult-thing.md");
  mkdirSync(join(root, ".sandcastle/specs/1-spec/issues"), { recursive: true });
  for (const [seconds, text] of steps) {
    writeFileSync(file, text);
    git(root, "add", "-A");
    spawnSync("git", ["commit", "-qm", "step"], {
      cwd: root,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "a",
        GIT_AUTHOR_EMAIL: "a@b.c",
        GIT_COMMITTER_NAME: "a",
        GIT_COMMITTER_EMAIL: "a@b.c",
        GIT_AUTHOR_DATE: `${seconds} +0000`,
        GIT_COMMITTER_DATE: `${seconds} +0000`,
      },
    });
  }
  return root;
}
const MIN = 60;
const T0 = 1_700_000_000;
const labels = "labels: [toddler, adult]";
const adultLog = (
  root: string,
  path: string,
  sessions?: { claude: string; codex: string },
) =>
  new AdultLog({
    timing: new Timing(path, () => 999_000_000),
    root,
    git: (args) => command("git", args, { cwd: root }),
    branch: (number) => `toddler/local-${number}`,
    sessions,
    now: () => 999_000_000,
  });

test("a files adult issue's opened, claimed and closed come from its file's git history; active time from claim to close", async () => {
  const root = adultRepo([
    [T0, `---\n${labels}\n---\nbody`],
    [T0 + 30 * MIN, `---\n${labels}\nassignee: sam\n---\nbody`],
    [T0 + 90 * MIN, `---\n${labels}\nassignee: sam\nstatus: closed\n---\nbody`],
  ]);
  const path = join(temp(), "t.jsonl");
  const tracker = new FilesTracker(root);
  await adultLog(root, path).note(
    [],
    "adult",
    "main",
    await tracker.adultHistory("adult"),
  );
  const got = read(path);
  assert.deepEqual(
    got.map((line) => [line.event, line.issue, line.at, line.v]),
    [
      ["opened", 7, T0 * 1000, 1],
      ["claimed", 7, T0 * 1000 + 30 * MIN * 1000, 1],
      ["closed", 7, T0 * 1000 + 90 * MIN * 1000, 1],
    ],
  );
  assert.equal(got[1].source, "assignee");
  assert.equal(got[2].source, "claim-to-close");
  assert.equal(got[2].activeMs, 60 * MIN * 1000);
  // Written once: a second pass adds nothing.
  await adultLog(root, path).note(
    [],
    "adult",
    "main",
    await tracker.adultHistory("adult"),
  );
  assert.equal(read(path).length, 3);
});

test("session timestamps that mention the issue time it, only when allowed, and keep no content", async () => {
  const root = adultRepo([
    [T0, `---\n${labels}\n---\nbody`],
    [T0 + 120 * MIN, `---\n${labels}\nstatus: closed\n---\nbody`],
  ]);
  const sessions = { claude: temp(), codex: temp() };
  const at = (minute: number) =>
    new Date((T0 + minute * MIN) * 1000).toISOString();
  const dir = join(sessions.claude, root.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir);
  // 5 and 10 min apart count; the 40 min gap does not; the line about issue 70 is not issue 7.
  writeFileSync(
    join(dir, "a.jsonl"),
    [
      [10, "working on issue 7"],
      [15, "more #7"],
      [25, "still local-7"],
      [65, "back to #7"],
      [70, "unrelated #70"],
    ]
      .map(([minute, text]) =>
        JSON.stringify({
          timestamp: at(minute as number),
          type: "user",
          message: { content: text },
        }),
      )
      .join("\n") +
      // Tool output that merely prints "#7" is not a mention.
      "\n" +
      JSON.stringify({
        timestamp: at(100),
        type: "user",
        message: {
          content: [{ type: "tool_result", content: "gh issue list: #7 open" }],
        },
      }),
  );
  // Codex: only a session for this repository counts.
  const day = join(sessions.codex, "2026/12/15");
  mkdirSync(day, { recursive: true });
  const rollout = (cwd: string, minute: number) =>
    [
      JSON.stringify({
        timestamp: at(0),
        type: "session_meta",
        payload: { cwd },
      }),
      JSON.stringify({
        timestamp: at(minute),
        payload: {
          type: "message",
          content: [{ type: "input_text", text: "issue 7" }],
        },
      }),
    ].join("\n");
  writeFileSync(join(day, "rollout-a.jsonl"), rollout(root, 30));
  writeFileSync(join(day, "rollout-b.jsonl"), rollout("/elsewhere", 31));
  const tracker = new FilesTracker(root);
  const history = await tracker.adultHistory("adult");

  const off = join(temp(), "off.jsonl");
  await adultLog(root, off).note([], "adult", "main", history);
  assert.equal(
    read(off).find((line) => line.event === "closed")!.source,
    undefined,
  );

  const on = join(temp(), "on.jsonl");
  await adultLog(root, on, sessions).note([], "adult", "main", history);
  const got = read(on);
  const claimed = got.find((line) => line.event === "claimed")!;
  assert.equal(claimed.source, "session");
  assert.equal(claimed.at, (T0 + 10 * MIN) * 1000);
  const closed = got.find((line) => line.event === "closed")!;
  assert.equal(closed.source, "sessions");
  // 10→15→25→30 minutes are gaps under 15; 30→65 is not; 65 is alone.
  assert.equal(closed.activeMs, 20 * MIN * 1000);
  assert.ok(!readFileSync(on, "utf8").includes("working on"));
});

const commitAt = (root: string, seconds: number) => {
  git(root, "add", "-A");
  spawnSync("git", ["commit", "-qm", "step"], {
    cwd: root,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "a",
      GIT_AUTHOR_EMAIL: "a@b.c",
      GIT_COMMITTER_NAME: "a",
      GIT_COMMITTER_EMAIL: "a@b.c",
      GIT_AUTHOR_DATE: `${seconds} +0000`,
      GIT_COMMITTER_DATE: `${seconds} +0000`,
    },
  });
};

test("a renamed issue file keeps its first commit as opened, and a deleted one is closed when it went", async () => {
  const root = adultRepo([[T0, `---\n${labels}\n---\nbody`]]);
  git(
    root,
    "mv",
    ".sandcastle/specs/1-spec/issues/7-adult-thing.md",
    ".sandcastle/specs/1-spec/issues/7-renamed.md",
  );
  commitAt(root, T0 + 60 * MIN);
  const tracker = new FilesTracker(root);
  const [renamed] = await tracker.adultHistory("adult");
  assert.equal(renamed.opened, T0 * 1000);
  assert.equal(renamed.closed, undefined);

  git(root, "rm", "-q", ".sandcastle/specs/1-spec/issues/7-renamed.md");
  commitAt(root, T0 + 90 * MIN);
  const [gone] = await tracker.adultHistory("adult");
  assert.equal(gone.number, 7);
  assert.equal(gone.opened, T0 * 1000);
  assert.equal(gone.closed, (T0 + 90 * MIN) * 1000);
  // Recorded as closed, it costs no more git calls.
  assert.deepEqual(
    await tracker.adultHistory("adult", () => new Set(["closed"])),
    [],
  );
});

test("without sessions, commits on the branch split at two-hour gaps, else claim to close", () => {
  const t = (minute: number) => minute * MIN * 1000;
  assert.deepEqual(
    activeTime([], [t(0), t(30), t(300), t(310)], t(0), t(400)),
    {
      activeMs: t(40),
      source: "commits",
    },
  );
  assert.deepEqual(activeTime([], [], t(5), t(65)), {
    activeMs: t(60),
    source: "claim-to-close",
  });
  assert.equal(activeTime([], [], undefined, t(65)), undefined);
  // A source with no measurable interval falls through to the next.
  assert.deepEqual(activeTime([t(1)], [t(2), t(60)], t(0), t(400)), {
    activeMs: t(58),
    source: "commits",
  });
  assert.deepEqual(activeTime([t(1), t(100)], [t(2)], t(0), t(400)), {
    activeMs: t(400),
    source: "claim-to-close",
  });
});

test("a forge adult issue with an assignee is claimed by the assignee when first seen, and closed when it leaves the list", async () => {
  const path = join(temp(), "t.jsonl");
  const log = adultLog(temp(), path);
  const open = [{ ...issue(9, ["toddler", "adult"]), assignees: ["sam"] }];
  await log.note(open, "adult", "main");
  await log.note([], "adult", "main");
  assert.deepEqual(
    read(path).map((line) => [line.event, line.source]),
    [
      ["opened", undefined],
      ["claimed", "assignee"],
      ["closed", "claim-to-close"],
    ],
  );
});

test("every open adult issue's sessions are scanned, each on its own throttle", async () => {
  const root = temp();
  const sessions = { claude: temp(), codex: temp() };
  const dir = join(sessions.claude, root.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir);
  const at = (ms: number) => new Date(ms).toISOString();
  writeFileSync(
    join(dir, "a.jsonl"),
    [
      JSON.stringify({
        timestamp: at(999_001_000),
        type: "user",
        message: { content: "issue 5" },
      }),
      JSON.stringify({
        timestamp: at(999_002_000),
        type: "user",
        message: { content: "issue 6" },
      }),
    ].join("\n"),
  );
  const path = join(temp(), "t.jsonl");
  await adultLog(root, path, sessions).note(
    [issue(5, ["toddler", "adult"]), issue(6, ["toddler", "adult"])],
    "adult",
    "main",
  );
  const claimed = read(path).filter((line) => line.event === "claimed");
  assert.deepEqual(claimed.map((line) => line.issue).sort(), [5, 6]);
});

test("a mention from before the issue opened is not its claim", async () => {
  const root = temp();
  const sessions = { claude: temp(), codex: temp() };
  const dir = join(sessions.claude, root.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir);
  writeFileSync(
    join(dir, "a.jsonl"),
    JSON.stringify({
      timestamp: new Date(1_000).toISOString(),
      type: "user",
      message: { content: "PR #5" },
    }),
  );
  const path = join(temp(), "t.jsonl");
  await adultLog(root, path, sessions).note(
    [issue(5, ["toddler", "adult"])],
    "adult",
    "main",
  );
  assert.deepEqual(
    read(path).map((line) => line.event),
    ["opened"],
  );
});

test("a forge adult issue keeps the tracker's own times, not the poll's", async () => {
  const path = join(temp(), "t.jsonl");
  await adultLog(temp(), path).note([], "adult", "main", [
    { number: 9, opened: 1_000, assigned: 2_000, closed: 5_000 },
  ]);
  const got = read(path);
  assert.deepEqual(
    got.map((line) => [line.event, line.at]),
    [
      ["opened", 1_000],
      ["claimed", 2_000],
      ["closed", 5_000],
    ],
  );
  assert.equal(got[2].activeMs, 3_000);
});
