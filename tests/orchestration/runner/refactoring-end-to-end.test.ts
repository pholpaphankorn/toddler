import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import {
  checkRefactoring,
  hotspots,
  refactoringDue,
} from "../../../src/orchestration/refactoring/index.ts";
import type { State } from "../../../src/domain/jobs/index.ts";
import type { Finding } from "../../../src/domain/findings/index.ts";
import { captureConsole } from "../../capture-console.ts";
import { config } from "../../runner-fixture.ts";
import { StageFailure } from "../../../src/orchestration/stage/errors.ts";

const finding = (title: string, over: Partial<Finding> = {}) => ({
  title,
  kind: "refactoring",
  severity: "low",
  fingerprint: {
    role: "refactoring",
    rule: "split",
    file: "src/big.ts",
    symbol: title,
  },
  steps: ["open src/big.ts"],
  expected: { path: "AGENTS.md", quote: "# A" },
  actual: "src/big.ts is too large",
  environment: { commit: "c", node: "n", git: "g", macos: "m" },
  evidence: "900 lines",
  acceptance: ["big.ts is split"],
  handsOn: false,
  adult: false,
  askBefore: "none",
  repro: "exit 1",
  ...over,
});

const job = (number: number) => ({
  number,
  branch: `b${number}`,
  baseBranch: "main",
  baseSha: "s",
  status: "landed" as const,
  reviewRounds: 0,
  mergeFixRounds: 0,
});

test("a review is due after 10 landed issues or 7 days, whichever first", () => {
  const day = 86_400_000;
  const now = Date.parse("2026-12-17T00:00:00Z");
  const state = (n: number, last?: number): State => ({
    repository: "r",
    jobs: Object.fromEntries(
      Array.from({ length: n }, (_, i) => [i + 1, job(i + 1)]),
    ),
    ...(last === undefined
      ? {}
      : { lastRefactoring: new Date(last).toISOString() }),
  });
  assert.equal(refactoringDue(state(9, now - day), now), undefined);
  assert.equal(refactoringDue(state(10, now - day), now)?.reason, "landed");
  assert.equal(refactoringDue(state(0, now - 7 * day), now)?.reason, "week");
  assert.equal(refactoringDue(state(0, now - 6 * day), now), undefined);
  assert.equal(refactoringDue(state(0), now)?.reason, "week");
  const counted = state(12, now - day);
  counted.refactoredLanded = [1, 2, 3, 4];
  assert.equal(refactoringDue(counted, now), undefined);
});

test("hotspots weigh how often and how much a file changes", () => {
  const log = [
    ...Array(8).fill("1\t1\tsrc/tiny-often.ts"),
    "400\t200\tsrc/big-once.ts",
    ...Array(5).fill("40\t20\tsrc/both.ts"),
    "3\t0\tsrc/gone.ts",
  ].join("\n");
  const spots = hotspots(log, (f) => (f.includes("gone") ? undefined : 100));
  assert.deepEqual(
    spots.map((s) => s.file),
    ["src/both.ts", "src/big-once.ts", "src/tiny-often.ts"],
  );
});

test("the gate keeps bounded refactorings, blockers first, and drops false links", () => {
  const a = finding("A first") as Finding;
  const b = finding("B second", { blockedBy: ["A first"] }) as Finding;
  const orphan = finding("C orphan", { blockedBy: ["Nowhere"] }) as Finding;
  const x = finding("X", { blockedBy: ["Y"] }) as Finding;
  const y = finding("Y", { blockedBy: ["X"] }) as Finding;
  const wrongKind = finding("D", { kind: "bug" }) as Finding;
  const huge = finding("E", {
    acceptance: ["1", "2", "3", "4", "5", "6"],
  }) as Finding;
  const { kept } = checkRefactoring([b, a, orphan, x, y, wrongKind, huge]);
  assert.deepEqual(
    kept.map((f) => f.title),
    ["A first", "B second"],
  );
});

function repo() {
  const root = mkdtempSync(join(tmpdir(), "refactoring-e2e-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  writeFileSync(join(root, "AGENTS.md"), "# A\n");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/big.ts"), "export {};\n");
  mkdirSync(join(root, ".sandcastle"));
  writeFileSync(join(root, ".sandcastle/config.json"), "{}");
  git("add", ".");
  git("commit", "-qm", "base");
  git("branch", "-M", "main");
  // The landed base the run reads as origin/main.
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return { root, git };
}

// The sandbox a refactoring session runs in: setup succeeds, the agent returns `found`. It keeps each prompt, each command the sandbox ran and the model and effort each agent was built with.
function sessionSandbox(root: string, found: Finding[]) {
  const prompts: string[] = [];
  const commands: string[] = [];
  const agents: { model: string; effort?: string }[] = [];
  const cli = (model: string, options?: { effort?: string }) => {
    agents.push({ model, effort: options?.effort });
    return {
      model,
      buildPrintCommand: () => ({ command: "cli", stdin: "" }),
    };
  };
  const sandcastle = {
    codex: cli,
    claudeCode: cli,
    createSandbox: async () => ({
      worktreePath: root,
      close: async () => ({}),
      exec: async (cmd: string) => {
        commands.push(cmd);
        return {
          exitCode: cmd.startsWith("umask") ? 0 : 1,
          stdout: "",
          stderr: "",
        };
      },
      run: async ({ prompt }: { prompt: string }) => {
        prompts.push(prompt);
        return {
          stdout: `<sandcastle-findings>${JSON.stringify({ findings: found })}</sandcastle-findings>`,
        };
      },
    }),
  };
  return { sandcastle, prompts, commands, agents };
}

test("through the runner, a refactoring session writes linked issues and leaves the checkout unchanged", async () => {
  const r = repo();
  const found = [
    finding("Split the parser"),
    finding("Rename parser helpers", { blockedBy: ["Split the parser"] }),
  ] as Finding[];
  const { sandcastle, prompts } = sessionSandbox(r.root, found);
  const { runner } = fixture(
    { loops: ["refactoring"] },
    {
      root: r.root,
      git: () => command,
      tracker: new FilesTracker(r.root),
      forge: new NoneForge(r.root),
      sandcastle,
    },
  );
  const before = r.git("status", "--porcelain");
  const head = r.git("rev-parse", "HEAD");
  const quietLog = captureConsole();
  const quietError = captureConsole("error");
  try {
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => tracked.push(p));
    await Promise.all(tracked);
  } finally {
    quietLog.restore();
    quietError.restore();
  }
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /read-only finder|Never edit files/);
  assert.match(prompts[0]!, /Hotspots/);
  assert.equal(r.git("status", "--porcelain"), before, "working tree changed");
  // The host landed the issues on the base; the role itself changed no source.
  assert.deepEqual(
    r
      .git("diff", "--name-only", head, "main")
      .split("\n")
      .filter((p) => p && !p.startsWith(".sandcastle/specs/")),
    [],
  );
  // Only the host's own finding branches exist besides main.
  assert.deepEqual(
    r
      .git("for-each-ref", "refs/heads", "--format=%(refname:short)")
      .split("\n")
      .filter((b) => b !== "main" && !/^toddler\/finding-\d+$/.test(b)),
    [],
  );
  const files = r
    .git("ls-tree", "-r", "--name-only", "main", "--", ".sandcastle/specs")
    .split("\n");
  const first = files.find((p) => p.includes("split-the-parser"))!;
  const second = files.find((p) => p.includes("rename-parser"))!;
  assert.ok(first && second, files.join(","));
  const firstNumber = /issues\/(\d+)-/.exec(first)![1];
  const text = r.git("show", `main:${second}`);
  assert.match(text, new RegExp(`blocked_by: \\[${firstNumber}\\]`));
  assert.match(text, /found-by-refactoring/);
  assert.ok(runner.store.state.lastRefactoring);
  assert.equal(
    readFileSync(join(r.root, "src/big.ts"), "utf8"),
    "export {};\n",
  );
});

// Spec 20 gives the refactoring role its own skills; a session links them and runs on the refactoring role's model and effort, never the testing role's skills or a pin set only on the review role.
test("a refactoring session links the refactoring role's skills and runs on its model and effort", async () => {
  const r = repo();
  const { sandcastle, prompts, commands, agents } = sessionSandbox(r.root, []);
  const { runner } = fixture(
    {
      loops: ["refactoring"],
      providers: ["claude"],
      roles: {
        ...config.roles,
        refactoring: {
          ...config.roles.refactoring,
          models: {
            ...config.roles.refactoring.models,
            claude: "refactoring-pin",
          },
          efforts: { claude: "high" },
        },
      },
    },
    {
      root: r.root,
      git: () => command,
      tracker: new FilesTracker(r.root),
      forge: new NoneForge(r.root),
      sandcastle,
    },
  );
  const quiet = captureConsole();
  try {
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => tracked.push(p));
    await Promise.all(tracked);
  } finally {
    quiet.restore();
  }
  assert.equal(prompts.length, 1);
  assert.deepEqual(agents, [{ model: "refactoring-pin", effort: "high" }]);
  const setup = commands.find((c) => c.startsWith("umask"))!;
  const linked = [...setup.matchAll(/\.claude\/skills\/"'([^']+)'/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(linked, config.roles.refactoring.skills);
});

// Ten landed issues since the last review: the landed trigger that starts one review.
const landedJobs = (n: number): State["jobs"] =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [
      i + 1,
      {
        number: i + 1,
        branch: `toddler/issue-${i + 1}`,
        baseBranch: "main",
        baseSha: "base",
        status: "landed",
        reviewRounds: 0,
        mergeFixRounds: 0,
      },
    ]),
  );

// One run holding the refactoring loop over `state`, whose agent returns one finding unless `fail` is set.
// `root` is the checkout the session runs on; `replay` replaces the host's replay of the session's findings.
function reviewRun(
  state: State,
  {
    fail = false,
    replay,
    root,
  }: {
    fail?: boolean;
    replay?: NonNullable<ReturnType<typeof fixture>["stage"]["replay"]>;
    root?: string;
  } = {},
) {
  const made = fixture(
    { loops: ["refactoring"] },
    { state, git: () => command, ...(root && { root }) },
  );
  const stages = { count: 0 };
  made.fakeStage.run = async () => {
    stages.count++;
    if (fail) throw new StageFailure("agent failed");
    return {
      log: "",
      sha: "base",
      stdout: `<sandcastle-findings>${JSON.stringify({ findings: [finding("Split the parser")] })}</sandcastle-findings>`,
      verification: "",
    };
  };
  if (replay) made.stage.replay = replay;
  return { ...made, stages };
}

test("ten landed issues start one review, and a replay that holds every finding still spends the trigger", async () => {
  const r = repo();
  const seeded = {
    repository: config.repository,
    jobs: landedJobs(10),
    lastRefactoring: new Date(Date.now() - 1000).toISOString(),
  };
  let entered!: () => void;
  const inReplay = new Promise<void>((resolve) => (entered = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const first = reviewRun(structuredClone(seeded), {
    root: r.root,
    replay: async () => {
      entered();
      await released;
      return [];
    },
  });
  const quiet = captureConsole();
  try {
    const tracked: Promise<void>[] = [];
    await fillSlots(first.runner, "main", (p) => tracked.push(p));
    await inReplay;
    // While the replay is held, the trigger is still due: nothing is marked yet.
    assert.equal(
      first.runner.store.state.lastRefactoring,
      seeded.lastRefactoring,
    );
    assert.equal(first.runner.store.state.refactoredLanded, undefined);
    release();
    await Promise.all(tracked);
  } finally {
    // A failed assertion above must not leave the parked replay holding the run open.
    release();
    quiet.restore();
  }
  assert.equal(first.stages.count, 1);
  assert.deepEqual(
    first.runner.store.state.refactoredLanded,
    Array.from({ length: 10 }, (_, i) => i + 1),
  );
  // A later run with the saved state finds the same ten issues already reviewed: no review starts.
  const later = reviewRun(structuredClone(first.runner.store.state), {
    root: r.root,
  });
  const tracked: Promise<void>[] = [];
  await fillSlots(later.runner, "main", (p) => tracked.push(p));
  await Promise.all(tracked);
  assert.equal(later.stages.count, 0);
});

test("a failed review keeps the landed trigger due for a later run", async () => {
  const r = repo();
  const seeded = {
    repository: config.repository,
    jobs: landedJobs(10),
    lastRefactoring: new Date(Date.now() - 1000).toISOString(),
  };
  const failed = reviewRun(structuredClone(seeded), {
    fail: true,
    root: r.root,
  });
  const quiet = captureConsole("error");
  try {
    const tracked: Promise<void>[] = [];
    await fillSlots(failed.runner, "main", (p) => tracked.push(p));
    await Promise.all(tracked);
  } finally {
    quiet.restore();
  }
  assert.equal(failed.stages.count, 1);
  assert.equal(failed.runner.store.state.refactoredLanded, undefined);
  assert.equal(
    failed.runner.store.state.lastRefactoring,
    seeded.lastRefactoring,
  );
  const retry = reviewRun(structuredClone(failed.runner.store.state), {
    root: r.root,
  });
  const tracked: Promise<void>[] = [];
  await fillSlots(retry.runner, "main", (p) => tracked.push(p));
  await Promise.all(tracked);
  assert.equal(retry.stages.count, 1);
});
