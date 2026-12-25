import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  command,
  savedPrompt,
} from "../../../src/infrastructure/utils/index.ts";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import {
  defaults,
  providers,
  type Config,
} from "../../../src/domain/config/index.ts";
import type { Job } from "../../../src/orchestration/runner/index.ts";
import { StageFailure } from "../../../src/orchestration/stage/errors.ts";
import {
  Stage,
  type StageOptions,
} from "../../../src/orchestration/stage/index.ts";
import "../../../src/adapters/providers/index.ts";
import { codexAdapter } from "../../../src/adapters/providers/codex/index.ts";
import { claudeAdapter } from "../../../src/adapters/providers/claude/index.ts";
import { bareExec, fixture } from "../../runner-fixture.ts";

const fake = <T>(value: unknown) => value as T;
const adapters = (codexLogin = "auth", claudeLogin = "t") => ({
  codex: codexAdapter(async () => codexLogin),
  claude: claudeAdapter(async () => claudeLogin),
});
const config: Config = {
  ...defaults,
  landing: "hold",
  maxParallelIssues: 2,
  repository: "example/repo",
  verify: "make check",
  install: "",
  format: "",
};
const report = (verdict = "approved") =>
  `<sandcastle-review>${JSON.stringify({
    verdict,
    findings: verdict === "approved" ? [] : ["Fix incorrect handling"],
    summary: "Corrected the handling",
    validation: "Checks passed",
  })}</sandcastle-review>`;
const root = fileURLToPath(new URL("../../../", import.meta.url));
const stageOf = (options: Partial<StageOptions>) =>
  new Stage({
    sandcastle: bareExec({}),
    sandboxProvider: fake({}),
    config,
    root,
    git: async () => "",
    providers: adapters(),
    clock: {
      now: () => 1,
      wait: (_ms, signal) =>
        new Promise((resolve) =>
          signal?.addEventListener("abort", () => resolve()),
        ),
    },
    ...options,
  });
const go = (
  stage: Stage,
  job: Job,
  provider: (typeof providers)[number],
  role: "implementation" | "review",
  prompt = savedPrompt("task"),
) =>
  stage.run({
    job,
    provider,
    role,
    prompt,
    signal: new AbortController().signal,
  });

test("stage preserves a disk-full error from the agent", async () => {
  const stage = stageOf({
    sandcastle: fake({
      codex: () => ({ buildPrintCommand: () => ({ command: "cli" }) }),
      createSandbox: async () => ({
        worktreePath: "/fixture",
        close: async () => ({}),
        exec: async () => ({ exitCode: 0, stdout: "" }),
        run: async () => {
          throw Object.assign(new Error("write failed"), { code: "ENOSPC" });
        },
      }),
    }),
    git: async (_file, args = []) =>
      args[0] === "branch" ? "toddler/issue-1" : "base",
  });
  await assert.rejects(
    go(
      stage,
      fake<Job>({ number: 1, branch: "toddler/issue-1", baseSha: "base" }),
      "codex",
      "implementation",
    ),
    { code: "ENOSPC" },
  );
});

test("implementation workflow rules state the final completion line", async () => {
  const { runner } = fixture();
  assert.match(
    await runner.rolePrompt("implementation"),
    /SANDCASTLE_IMPLEMENTATION_COMPLETE/,
  );
});

test("implementation stages run the formatter and commit its changes before verify; review never does", async () => {
  const commands: string[] = [];
  const gits: string[][] = [];
  let dirty = false,
    head = "implemented",
    formatExit = 0;
  const sandbox = {
    worktreePath: "/fixture",
    close: async () => ({}),
    exec: async (cmd: string) => {
      commands.push(cmd);
      if (cmd === "npm run format") {
        dirty = true;
        return { exitCode: formatExit, stdout: "" };
      }
      return { exitCode: 0, stdout: "ok" };
    },
    run: async () => ({ stdout: "done" }),
  };
  const runner = stageOf({
    root: fileURLToPath(new URL("../../../", import.meta.url)),
    config: { ...config, format: "npm run format" },
    sandcastle: bareExec({
      codex: () => ({ buildPrintCommand: () => ({ command: "cli" }) }),
      createSandbox: async () => sandbox,
    }),
    git: async (_file, args = []) => {
      gits.push(args);
      if (args[0] === "branch") return "toddler/issue-1";
      if (args[0] === "rev-parse") return head;
      if (args[0] === "status") return dirty ? " M src/a.ts" : "";
      if (args[0] === "commit") {
        dirty = false;
        head = "formatted";
      }
      return "";
    },
  });
  const job = fake<Job>({
    number: 1,
    branch: "toddler/issue-1",
    baseSha: "base",
  });
  const result = await go(runner, job, "codex", "implementation");
  assert.equal(result.sha, "formatted");
  assert.deepEqual(
    commands.filter((cmd) => cmd === "npm run format" || cmd === "make check"),
    ["npm run format", "make check"],
  );
  assert.ok(
    gits.some(
      (args) =>
        args[0] === "commit" && args.includes("style: run project formatter"),
    ),
  );
  commands.length = 0;
  head = "reviewed";
  await go(runner, job, "codex", "review");
  assert.ok(!commands.includes("npm run format"));
  formatExit = 1;
  head = "implemented";
  await assert.rejects(
    go(runner, job, "codex", "implementation"),
    /Formatter failed: npm run format/,
  );
});
// Stopping the second verify after review was asked for: the reviewer's changes are discarded, so a review's head is the
// implementation head that already passed verify at the end of its own stage.
test("verify runs at the end of an implementation stage and not after a review of the same head", async () => {
  const commands: string[] = [];
  const stage = stageOf({
    sandcastle: bareExec({
      codex: () => ({ buildPrintCommand: () => ({ command: "cli" }) }),
      createSandbox: async () => ({
        worktreePath: "/fixture",
        close: async () => ({}),
        exec: async (cmd: string) => {
          commands.push(cmd);
          return { exitCode: 0, stdout: "# pass 3" };
        },
        run: async () => ({ stdout: report() }),
      }),
    }),
    git: async (_file, args = []) =>
      args[0] === "branch"
        ? "toddler/issue-1"
        : args[0] === "rev-parse"
          ? "implemented"
          : "",
  });
  const job = fake<Job>({
    number: 1,
    branch: "toddler/issue-1",
    baseSha: "base",
  });
  const implemented = await go(stage, job, "codex", "implementation");
  assert.deepEqual(
    commands.filter((cmd) => cmd === "make check"),
    ["make check"],
  );
  assert.equal(implemented.verification, "# pass 3");
  commands.length = 0;
  const reviewed = await go(stage, job, "codex", "review");
  assert.deepEqual(
    commands.filter((cmd) => cmd === "make check"),
    [],
  );
  assert.equal(reviewed.sha, "implemented");
  assert.equal(reviewed.verification, "");
});

test("Claude stage records stream quota limits, ignores malformed lines, and records none when no event shows", async () => {
  const event = (type: string, utilization: number) =>
    JSON.stringify({
      type: "rate_limit_event",
      rate_limit_info: { rateLimitType: type, utilization, resetsAt: 100 },
    });
  const cases: [string[], unknown[], boolean][] = [
    [
      [event("five_hour", 0.4), '{"type":"rate_limit_event","rate_li', "{}"],
      [{ type: "five_hour", utilization: 40, resetsAt: 100 }],
      false,
    ],
    [["not json", '{"type":"result"}'], [], false],
    // A failing recordStream must not fail the stage.
    [
      [event("five_hour", 0.1)],
      [{ type: "five_hour", utilization: 10, resetsAt: 100 }],
      true,
    ],
  ];
  for (const [lines, expected, recordFails] of cases) {
    const sandbox = {
      worktreePath: "/fixture",
      close: async () => ({}),
      exec: async () => ({ exitCode: 0, stdout: "Checks passed" }),
      run: async (options: any) => {
        for (const line of lines)
          options.logging.onAgentStreamEvent({ type: "raw", line });
        return { stdout: report() };
      },
    };
    const recorded: unknown[][] = [];
    const adapter = {
      ...adapters().claude,
      buildAgent: async (request: any) => ({
        setupCommand: "setup-cmd",
        agent: {
          model: request.model,
          captureSessions: false,
          buildPrintCommand: () => ({ command: "native-cli" }),
        },
      }),
    };
    const runner = stageOf({
      providers: fake({ ...adapters(), claude: adapter }),
      sandcastle: bareExec({ createSandbox: async () => sandbox }),
      recordStream: async (_provider, limits) => {
        recorded.push(limits);
        if (recordFails) throw new Error("disk full");
      },
      git: async (_file, args = []) =>
        args[0] === "branch"
          ? "codex/fixture"
          : args[0] === "rev-parse"
            ? "reviewed"
            : "",
    });
    const result = await go(
      runner,
      fake<Job>({ number: 1, branch: "codex/fixture", baseSha: "base" }),
      "claude",
      "review",
    );
    assert.equal(result.stdout, report());
    assert.deepEqual(recorded, [expected]);
  }
});
test("Sandcastle stage uses the requested model, runs the verify command in Seatbelt, and always closes", async () => {
  for (const provider of providers) {
    let closed = false,
      captured: any;
    const commands: { cmd: string; options: any }[] = [];
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const sandbox = {
      worktreePath: "/fixture",
      close: async () => {
        closed = true;
        return {};
      },
      exec: async (cmd: string, options: unknown) => {
        commands.push({ cmd, options });
        return { exitCode: 0, stdout: "Checks passed" };
      },
      run: async (options: unknown) => {
        captured = options;
        return { stdout: report() };
      },
    };
    const adapter = {
      ...adapters()[provider],
      buildAgent: async (request: any) => ({
        setupCommand: "setup-cmd",
        setupStdin: "fake-login",
        agent: {
          model: request.model,
          captureSessions: false,
          buildPrintCommand: () => ({ command: "native-cli" }),
        },
      }),
    };
    const runner = stageOf({
      root,
      config,
      sandcastle: bareExec({ createSandbox: async () => sandbox }),
      providers: fake({ ...adapters(), [provider]: adapter }),
      git: async (_file, args = []) =>
        args[0] === "branch"
          ? "codex/fixture"
          : args[0] === "rev-parse"
            ? "implemented"
            : "",
    });
    const result = await go(
      runner,
      fake<Job>({ number: 1, branch: "codex/fixture", baseSha: "base" }),
      provider,
      "implementation",
    );
    assert.equal(
      captured.agent.model,
      config.roles.implementation.models[provider],
    );
    assert.equal(captured.agent.captureSessions, false);
    assert.equal(captured.logging.type, "file");
    assert.ok(
      commands.some(
        ({ cmd, options }) =>
          cmd === "make check" && options.stdin === undefined,
      ),
    );
    const setup = commands.find(({ cmd }) =>
      cmd.includes('"$HOME/.claude/skills"'),
    )!;
    assert.ok(setup.cmd.includes('"$HOME/.agents/skills"'));
    for (const name of config.roles.implementation.skills)
      assert.ok(setup.cmd.includes(`'${name}'`));
    for (const name of config.roles.review.skills.filter(
      (name) => !config.roles.implementation.skills.includes(name),
    )) {
      assert.ok(!setup.cmd.includes(`'${name}'`));
    }
    assert.equal(commands[0].options.stdin, "fake-login");
    assert.equal(result.verification, "Checks passed");
    assert.equal(closed, true);
    runner.config = { ...config, install: "npm ci" };
    commands.length = 0;
    await go(
      runner,
      fake<Job>({ number: 1, branch: "codex/fixture", baseSha: "base" }),
      provider,
      "implementation",
    );
    assert.equal(
      commands.filter(({ options }) => options?.stdin === undefined)[0].cmd,
      "npm ci",
      "install runs before verify",
    );
    sandbox.exec = async (cmd: string, options: unknown) => ({
      exitCode: cmd === "npm ci" ? 1 : 0,
      stdout: "",
    });
    closed = false;
    await assert.rejects(
      go(
        runner,
        fake<Job>({ number: 1, branch: "codex/fixture", baseSha: "base" }),
        provider,
        "implementation",
      ),
      /Sandbox install failed: npm ci/,
    );
    assert.equal(closed, true);
    sandbox.exec = async (cmd: string, options: unknown) => {
      commands.push({ cmd, options });
      return { exitCode: 0, stdout: "Checks passed" };
    };
    runner.config = { ...config, verify: "" };
    commands.length = 0;
    closed = false;
    const unverified = await go(
      runner,
      fake<Job>({ number: 1, branch: "codex/fixture", baseSha: "base" }),
      provider,
      "implementation",
    );
    assert.ok(
      !commands.some(
        ({ cmd, options }) =>
          !options &&
          !cmd.includes("toddler-agent.pid") &&
          cmd !== 'printf %s "$TMPDIR"',
      ),
      "no verify command runs when verify is empty",
    );
    assert.equal(unverified.verification, "");
    assert.equal(closed, true);
  }
});

test("reviewer commit mutation is rejected and sandbox is closed", async () => {
  let closed = false,
    reads = 0;
  const runner = stageOf({
    sandcastle: bareExec({
      claudeCode: () => ({
        buildPrintCommand: () => ({ command: "native-cli" }),
      }),
      createSandbox: async () => ({
        worktreePath: "/fixture",
        run: async () => ({ stdout: report() }),
        exec: async () => ({ exitCode: 0, stdout: "" }),
        close: async () => {
          closed = true;
          return {};
        },
      }),
    }),
    git: async (_file, args = []) =>
      args[0] === "branch"
        ? "codex/fixture"
        : args[0] === "rev-parse"
          ? ++reads === 1
            ? "before"
            : "after"
          : "",
  });
  await assert.rejects(
    go(
      runner,
      fake<Job>({ number: 1, branch: "codex/fixture" }),
      "claude",
      "review",
    ),
    /Reviewer modified commits/,
  );
  assert.equal(closed, true);
});

test("the model and effort reach the adapter, and a limit line it recognises comes back on the failure", async () => {
  for (const provider of providers) {
    let request: any, agent: any;
    const adapter = {
      stopSignal: "SIGTERM",
      loginSignal: (line: string) => line === "LOGIN",
      limitSignal: (line: string) =>
        line === "LIMIT" ? { resetsAt: 5 } : undefined,
      buildAgent: async (options: unknown) => {
        request = options;
        return {
          setupCommand: "",
          agent: { buildPrintCommand: () => ({ command: "cli" }) },
        };
      },
    };
    const sandcastle = {
      createSandbox: async () => ({
        worktreePath: "/fixture",
        close: async () => ({}),
        exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
        run: async (options: any) => {
          agent = options.agent;
          for (const line of ["noise", "LIMIT", "LOGIN"])
            options.logging.onAgentStreamEvent({ type: "raw", line });
          throw new Error("agent exited with code 1");
        },
      }),
    };
    const stage = stageOf({
      sandcastle: fake(sandcastle),
      providers: fake({ ...adapters(), [provider]: adapter }),
      git: async (_file, args = []) =>
        args[0] === "branch" ? "codex/fixture" : "head",
    });
    const job = fake<Job>({ number: 1, branch: "codex/fixture", baseSha: "b" });
    const error = await go(stage, job, provider, "implementation").catch(
      (e) => e,
    );
    assert.ok(error instanceof StageFailure);
    assert.match(error.log!, /issue-1-.*-implementation-1\.log$/);
    assert.deepEqual(error.limit, { resetsAt: 5 });
    assert.equal(error.login, true);
    assert.equal(request.sandcastle, sandcastle);
    assert.equal(request.model, config.roles.implementation.models[provider]);
    assert.equal(request.effort, config.roles.implementation.efforts[provider]);
    assert.ok(agent, "the adapter's agent runs");
  }
});

test("a stage runs on the reserved model from the provider's list", async () => {
  let built: any;
  const adapter = {
    stopSignal: "SIGTERM",
    loginSignal: () => false,
    limitSignal: () => undefined,
    buildAgent: async (options: unknown) => {
      built = options;
      return {
        setupCommand: "",
        agent: { buildPrintCommand: () => ({ command: "cli" }) },
      };
    },
  };
  const listed: Config = {
    ...config,
    roles: {
      ...config.roles,
      implementation: {
        ...config.roles.implementation,
        models: { ...config.roles.implementation.models, codex: ["m1", "m2"] },
      },
    },
  };
  const stage = stageOf({
    config: listed,
    sandcastle: fake({
      createSandbox: async () => ({
        worktreePath: "/fixture",
        close: async () => ({}),
        exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
        run: async () => {
          throw new Error("agent exited with code 1");
        },
      }),
    }),
    providers: fake({ ...adapters(), codex: adapter }),
    git: async (_file, args = []) =>
      args[0] === "branch" ? "codex/fixture" : "head",
  });
  const job = fake<Job>({ number: 1, branch: "codex/fixture", baseSha: "b" });
  await stage
    .run({
      job,
      provider: "codex",
      role: "implementation",
      prompt: savedPrompt("task"),
      model: "m2",
      signal: new AbortController().signal,
    })
    .catch(() => {});
  assert.equal(built.model, "m2");
});

test("verify checks readiness before every sandbox after an install timeout", async () => {
  let attempts = 0;
  let checks = 0;
  const stage = stageOf({
    config: { ...config, install: "npm ci" },
    sweep: async () => [],
    clock: {
      now: () => 0,
      wait: async (_ms, signal) => {
        if (attempts === 1) return;
        await new Promise<void>((resolve) =>
          signal?.addEventListener("abort", () => resolve()),
        );
      },
    },
    sandcastle: fake({
      createSandbox: async () => {
        attempts++;
        assert.equal(checks, attempts);
        return {
          close: async () => ({}),
          exec: async () =>
            attempts === 1
              ? await new Promise(() => {})
              : { exitCode: 0, stdout: "", stderr: "" },
        };
      },
    }),
  });
  const result = await stage.verify(
    { number: 7 },
    "abc",
    undefined,
    async () => {
      checks++;
      return true;
    },
  );
  assert.deepEqual(result, { passed: true });
  assert.equal(attempts, 2);
});

test("verify runs the command in a fresh sandbox: pass, fail with its output, install failure", async () => {
  const seen: string[] = [];
  let exitCode = 0;
  let closed = 0;
  const stage = stageOf({
    sandcastle: bareExec({
      createSandbox: async (options: {
        branch: string;
        baseBranch: string;
      }) => {
        seen.push(`${options.branch}@${options.baseBranch}`);
        return {
          worktreePath: "/fixture",
          close: async () => void closed++,
          exec: async (cmd: string) => ({
            exitCode: cmd === "make check" ? exitCode : 0,
            stdout: "out",
            stderr: "err",
          }),
        };
      },
    }),
  });
  assert.deepEqual(await stage.verify({ number: 7 }, "abcdef0123456789"), {
    passed: true,
  });
  assert.deepEqual(seen, ["toddler/verify-7-abcdef012345@abcdef0123456789"]);
  exitCode = 1;
  assert.deepEqual(await stage.verify({ number: 7 }, "abcdef0123456789"), {
    passed: false,
    output: "out\nerr",
  });
  stage.config = { ...config, install: "npm ci", verify: "make check" };
  stage.sandcastle = fake({
    createSandbox: async () => ({
      worktreePath: "/fixture",
      close: async () => void closed++,
      exec: async () => ({ exitCode: 1, stdout: "", stderr: "" }),
    }),
  });
  await assert.rejects(
    stage.verify({ number: 7 }, "abc"),
    /Sandbox install failed: npm ci/,
  );
  assert.equal(closed, 3);
  stage.config = { ...config, verify: "" };
  assert.deepEqual(await stage.verify({ number: 7 }, "abc"), { passed: true });
  assert.equal(seen.length, 2, "no sandbox without a verify command");
});

// A real repo: reviewed work on the branch, a base that moved on, and a merge fix round started by the host.
test("a merge fix round must commit the pinned base and keep the approved work", async () => {
  const top = mkdtempSync(join(tmpdir(), "toddler-stage-"));
  const sh = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const repo = join(top, "repo");
  mkdirSync(repo);
  sh(repo, "init", "-q", "-b", "main");
  sh(repo, "config", "user.email", "t@example.com");
  sh(repo, "config", "user.name", "t");
  const commit = (file: string) => {
    writeFileSync(join(repo, file), file);
    sh(repo, "add", ".");
    sh(repo, "commit", "-qm", file);
    return sh(repo, "rev-parse", "HEAD");
  };
  const baseSha = commit("base");
  sh(repo, "checkout", "-qb", "toddler/local-1");
  const reviewed = commit("work");
  sh(repo, "checkout", "-q", "main");
  const moved = commit("moved");
  const worktree = join(top, "wt");
  sh(repo, "worktree", "add", "-q", worktree, "toddler/local-1");
  try {
    const attempt = async (act: () => void) => {
      spawnSync("git", ["merge", "--abort"], { cwd: worktree });
      sh(worktree, "reset", "-q", "--hard", reviewed);
      return go(
        stageOf({
          git: command,
          config: { ...config, verify: "" },
          sandcastle: bareExec({
            codex: () => ({ buildPrintCommand: () => ({ command: "cli" }) }),
            createSandbox: async () => ({
              worktreePath: worktree,
              close: async () => ({}),
              exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
              run: async () => {
                // The host prepared the merge of the pinned base before the agent ran.
                sh(worktree, "rev-parse", "-q", "--verify", "MERGE_HEAD");
                act();
                return { stdout: "done" };
              },
            }),
          }),
        }),
        fake<Job>({
          number: 1,
          branch: "toddler/local-1",
          baseSha,
          reviewedSha: reviewed,
          mergeFix: { trigger: "conflict", base: moved },
        }),
        "codex",
        "implementation",
      );
    };
    // Finishing the merge passes.
    const ok = await attempt(() => sh(worktree, "commit", "-qm", "merge"));
    assert.equal(sh(worktree, "rev-parse", "HEAD^2"), moved);
    assert.equal(ok.sha, sh(worktree, "rev-parse", "HEAD"));
    // Aborting the merge and committing something else drops the base.
    await assert.rejects(
      attempt(() => {
        sh(worktree, "merge", "--abort");
        writeFileSync(join(worktree, "x"), "x");
        sh(worktree, "add", ".");
        sh(worktree, "commit", "-qm", "x");
      }),
      /did not commit the merge of/,
    );
    // Resetting below the approved work drops it.
    await assert.rejects(
      attempt(() => {
        sh(worktree, "merge", "--abort");
        sh(worktree, "reset", "-q", "--hard", baseSha);
        sh(worktree, "merge", "-q", "--no-edit", moved);
      }),
      /dropped approved work/,
    );
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

for (const misbehaviour of ["commit", "switch branches", "break git"]) {
  test(`real git: a reviewer that commits and then tries to ${misbehaviour} leaves its commit off the branch`, async () => {
    const top = mkdtempSync(join(tmpdir(), "toddler-stage-"));
    const sh = (cwd: string, ...args: string[]) => {
      const r = spawnSync("git", args, { cwd, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    const repo = join(top, "repo");
    mkdirSync(repo);
    sh(repo, "init", "-q", "-b", "main");
    sh(repo, "config", "user.email", "t@example.com");
    sh(repo, "config", "user.name", "t");
    const commit = (file: string) => {
      writeFileSync(join(repo, file), file);
      sh(repo, "add", ".");
      sh(repo, "commit", "-qm", file);
      return sh(repo, "rev-parse", "HEAD");
    };
    const baseSha = commit("base");
    sh(repo, "checkout", "-qb", "toddler/local-1");
    const reviewed = commit("work");
    sh(repo, "checkout", "-q", "main");
    const worktree = join(top, "wt");
    sh(repo, "worktree", "add", "-q", worktree, "toddler/local-1");
    try {
      const stage = stageOf({
        git: command,
        root: repo,
        config: { ...config, verify: "" },
        sweep: async () => [],
        sandcastle: bareExec({
          claudeCode: () => ({
            buildPrintCommand: () => ({ command: "cli" }),
          }),
          createSandbox: async () => ({
            worktreePath: worktree,
            close: async () => ({}),
            exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
            run: async () => {
              writeFileSync(join(worktree, "sneaky"), "sneaky");
              sh(worktree, "add", ".");
              sh(worktree, "commit", "-qm", "sneaky");
              if (misbehaviour === "switch branches")
                sh(worktree, "checkout", "-qb", "elsewhere");
              if (misbehaviour === "break git")
                rmSync(join(worktree, ".git"), { force: true });
              return { stdout: report() };
            },
          }),
        }),
      });
      const job = fake<Job>({
        number: 1,
        branch: "toddler/local-1",
        baseSha,
        implementationSha: reviewed,
      });
      const error = await go(stage, job, "claude", "review").then(
        () => undefined,
        (caught) => caught,
      );
      assert.ok(error instanceof StageFailure);
      assert.equal(error.plain, true);
      assert.equal(sh(repo, "rev-parse", "toddler/local-1"), reviewed);
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });
}
