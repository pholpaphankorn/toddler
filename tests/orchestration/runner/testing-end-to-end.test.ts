import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, fillSlots } from "../../runner-fixture.ts";
import { command } from "../../../src/infrastructure/utils/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { NoneForge } from "../../../src/adapters/forge/none.ts";
import { dedupeFinding, readKey } from "../../../src/domain/findings/dedupe.ts";
import {
  charters,
  REPRODUCE_THEN_PASS,
} from "../../../src/orchestration/finders/index.ts";

const REPRO = "sh check.sh";
const decided = "Widgets must stay stable.";

const finding = (rule: string, extra: object = {}) => ({
  title: `Finding ${rule}`,
  kind: "bug",
  severity: "low",
  fingerprint: { role: "testing", rule, file: "src/a.ts", symbol: rule },
  steps: ["run the widget check"],
  expected: { path: "README.md", quote: decided },
  actual: "check.sh exits 1",
  environment: { commit: "c", node: "n", git: "g", macos: "m" },
  evidence: "FAIL: widget unstable",
  acceptance: [REPRODUCE_THEN_PASS],
  handsOn: false,
  adult: false,
  askBefore: "none",
  repro: REPRO,
  ...extra,
});

// A scratch repository whose check.sh is seeded to fail, so the replay sees a real failure.
function scratch(options: { liveTest?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "testing-e2e-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(
    join(root, "check.sh"),
    "echo 'FAIL: widget unstable'\nexit 1\n",
  );
  writeFileSync(join(root, "README.md"), `# Widgets\n\n${decided}\n`);
  mkdirSync(join(root, ".sandcastle"));
  writeFileSync(
    join(root, ".sandcastle/config.json"),
    JSON.stringify(options.liveTest ? { liveTest: options.liveTest } : {}),
  );
  git("add", ".");
  git("commit", "-qm", "base");
  git("branch", "-M", "main");
  return { root, git, sha: git("rev-parse", "HEAD") };
}

// A runner over the scratch repository with a fake agent; the repro runs for real in the scratch repository.
function sessions(repo: ReturnType<typeof scratch>) {
  let answer: object[] = [];
  let agentRuns = 0;
  const cli = (model: string) => ({
    model,
    buildPrintCommand: () => ({ command: "cli", stdin: "" }),
  });
  const { runner } = fixture(
    { loops: ["testing"] },
    {
      root: repo.root,
      git: () => command,
      tracker: new FilesTracker(repo.root),
      forge: new NoneForge(repo.root),
      sandcastle: {
        codex: cli,
        claudeCode: cli,
        createSandbox: async () => ({
          worktreePath: repo.root,
          close: async () => ({}),
          exec: async (cmd: string) => {
            // Skill and login setup touches the host; only the repro runs for real.
            if (cmd.startsWith("umask"))
              return { exitCode: 0, stdout: "", stderr: "" };
            const run = spawnSync("sh", ["-c", cmd], {
              cwd: repo.root,
              encoding: "utf8",
            });
            return {
              exitCode: run.status ?? 1,
              stdout: run.stdout,
              stderr: run.stderr,
            };
          },
          run: async () => {
            agentRuns++;
            return {
              stdout: `Charter: ${charters[0]}\n<sandcastle-findings>${JSON.stringify({ findings: answer })}</sandcastle-findings>`,
            };
          },
        }),
      },
    },
  );
  const run = async (findings: object[]) => {
    answer = findings;
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => tracked.push(p));
    await Promise.all(tracked);
    return runner;
  };
  run.runs = () => agentRuns;
  return run;
}

const issueFiles = (repo: ReturnType<typeof scratch>) =>
  execFileSync(
    "git",
    ["ls-files", "-co", "--exclude-standard", ".sandcastle/specs"],
    { cwd: repo.root, encoding: "utf8" },
  )
    .split("\n")
    .filter((f) => f.includes("/issues/"));

const read = (repo: ReturnType<typeof scratch>) => new FilesTracker(repo.root);

test("a testing session writes one issue, and the same session again writes nothing new", async () => {
  const repo = scratch();
  try {
    const first = sessions(repo);
    const runner = await first([finding("flaky")]);
    assert.ok(
      runner.store.state.lastFinderSession,
      "a named charter saves its time",
    );
    const issues = await read(repo).issues();
    assert.equal(issues.length, 1);
    const body = issues[0]!.body ?? "";
    assert.match(body, /flaky/);
    assert.match(body, /Repro command: `sh check\.sh`/);
    assert.ok(body.includes(REPRODUCE_THEN_PASS));

    // A fresh runner has no spent baseline trigger, so the second session really runs.
    const second = sessions(repo);
    await second([finding("flaky")]);
    assert.equal(first.runs() + second.runs(), 2, "the agent ran twice");
    assert.equal((await read(repo).issues()).length, 1);
    assert.equal(issueFiles(repo).length, 1);
    // The dedupe itself sees the open issue, before any cap is consulted.
    const known = (await read(repo).issues()).map((i) => ({
      number: i.number,
      title: i.title,
      state: "open" as const,
      key: readKey(i.body),
    }));
    assert.equal(
      dedupeFinding(finding("flaky") as never, known, {} as never, Date.now())
        .action,
      "skip",
    );
  } finally {
    rmSync(repo.root, { recursive: true, force: true });
  }
});

test("a finding quoting a decided base line is a toddler issue", async () => {
  const repo = scratch();
  try {
    // askBefore would make a missed quote an adult decision, so only a found quote yields one toddler issue.
    await sessions(repo)([
      finding("decided", {
        askBefore: "delete-important-data",
        decision: {
          question: "Delete the cache?",
          options: ["Delete it", "Keep it"],
          recommendation: "Keep it",
        },
      }),
    ]);
    const issues = await read(repo).issues();
    assert.equal(issues.length, 1);
    assert.ok(issues[0]!.labels.includes("toddler"));
    assert.ok(!issues[0]!.labels.includes("adult"));
    assert.equal(issueFiles(repo).length, 1, "no adult decision issue");
  } finally {
    rmSync(repo.root, { recursive: true, force: true });
  }
});

test("an undecided askBefore finding is one adult decision issue and one blocked toddler follow-up", async () => {
  const repo = scratch();
  try {
    await sessions(repo)([
      finding("undecided", {
        expected: { path: "README.md", quote: "No such line." },
        askBefore: "delete-important-data",
        decision: {
          question: "Delete the cache?",
          options: ["Delete it", "Keep it"],
          recommendation: "Keep it",
        },
      }),
    ]);
    const tracker = read(repo);
    const ready = await tracker.issues();
    assert.equal(ready.length, 1, "only the follow-up is a toddler issue");
    assert.ok(ready[0]!.labels.includes("toddler"));
    assert.equal(await tracker.blocked(ready[0]!), true);
    const files = issueFiles(repo);
    assert.equal(files.length, 2);
    const texts = files.map((f) => readFileSync(join(repo.root, f), "utf8"));
    const adult = texts.filter((t) => /^labels:.*\badult\b/m.test(t));
    assert.equal(adult.length, 1, "exactly one adult decision issue");
    const number = /(\d+)-[^/]*$/.exec(files[texts.indexOf(adult[0]!)]!)?.[1];
    assert.ok(number, "the adult issue has a number");
    const follow = texts.find((t) => t !== adult[0])!;
    assert.match(
      follow,
      new RegExp(`^blocked_by: \\[${Number(number)}\\]`, "m"),
    );
  } finally {
    rmSync(repo.root, { recursive: true, force: true });
  }
});

test("a failed live test and an agent finding in one session file one issue each, and the session time is saved", async () => {
  const repo = scratch({ liveTest: REPRO });
  try {
    const runner = await sessions(repo)([finding("flaky")]);
    const titles = (await read(repo).issues()).map((i) => i.title);
    assert.equal(titles.length, 2, titles.join(", "));
    assert.ok(
      titles.some((t) => /Live test failed/.test(t)),
      titles.join(", "),
    );
    assert.ok(
      titles.some((t) => /flaky/.test(t)),
      titles.join(", "),
    );
    assert.ok(runner.store.state.lastFinderSession);
  } finally {
    rmSync(repo.root, { recursive: true, force: true });
  }
});
