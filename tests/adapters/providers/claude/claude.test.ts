// Owns Claude adapter tests; leaves login and usage coverage to sibling tests.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import * as sandcastle from "@ai-hero/sandcastle";
import { weeklyLeft } from "../../../../src/domain/quota/reading.ts";
import type { LimitSignal } from "../../../../src/adapters/providers/adapter.ts";
import { nativeSandbox, sandboxSkip } from "../../../native-sandbox.ts";
import { blankedSandboxEnv } from "../../../../src/infrastructure/sandbox/agent.ts";
const now = Date.now();
const fake = <T>(value: unknown) => value as T;
const dir = fileURLToPath(
  new URL("../../../fixtures/limits/", import.meta.url),
);
const local = (a: number[]) =>
  new Date(a[0], a[1] - 1, a[2], a[3], a[4]).getTime();
import type { Reading } from "../../../../src/infrastructure/utils/index.ts";
import { claudeAdapter } from "../../../../src/adapters/providers/claude/index.ts";
import { claudeUsage } from "../../../../src/adapters/providers/claude/usage.ts";
const claude = claudeAdapter(async () => "fake-oauth");
test("Claude parses limits and ignores unrelated and surface rows", () => {
  const reset = new Date(now + 100000).toISOString();
  const reading = claudeUsage(
    {
      limits: [
        { kind: "session", percent: 20, resets_at: reset },
        { kind: "weekly_all", percent: 30, resets_at: null },
        {
          kind: "weekly_scoped",
          percent: 80,
          resets_at: reset,
          scope: { model: { display_name: "Fable 5" } },
        },
        {
          kind: "weekly_scoped",
          percent: 100,
          scope: { surface: {}, model: { display_name: "ignored" } },
        },
        { kind: "seven_day_oauth_apps", percent: 100 },
      ],
    },
    now,
  );
  assert.equal(reading.fiveHour?.remainingPercent, 80);
  assert.equal(reading.fiveHour?.resetsAt, (now + 100000) / 1000);
  assert.equal(reading.weekly?.remainingPercent, 70);
  assert.deepEqual(Object.keys(reading.weeklyByModel), ["Fable 5"]);
  assert.equal(weeklyLeft(reading, "claude-fable-5", "claude"), 20);
  assert.equal(weeklyLeft(reading, "claude-other", "claude"), 70);
  assert.equal(
    claudeUsage(
      {
        limits: [
          { kind: "weekly_all", percent: 25 },
          { kind: "session", percent: null },
        ],
      },
      now,
    ).fiveHour,
    null,
  );
  assert.throws(() => claudeUsage({}, now));
  assert.throws(() => claudeUsage({ limits: [] }, now));
});
test("Claude ignores invalid percentages in unrelated and unscoped rows", () => {
  const reading = claudeUsage(
    fake({
      limits: [
        { kind: "weekly_all", percent: 20 },
        { kind: "seven_day_oauth_apps", percent: "unknown" },
        { kind: "weekly_scoped", percent: "unknown", scope: {} },
      ],
    }),
    now,
  );
  assert.equal(reading.weekly?.remainingPercent, 80);
  assert.deepEqual(reading.weeklyByModel, {});
});

test("Claude reports no ordinary usage permission", () => {
  assert.equal(
    claudeUsage({ limits: [{ kind: "weekly_all", percent: 5 }] }, now).allowed,
    null,
  );
});

test("Claude ignores Codex usage-limit errors", () => {
  const line = JSON.stringify({
    type: "error",
    message: "You’ve hit your usage limit. Try again at Dec 5th, 2030 3:04 PM.",
  });
  assert.equal(claude.limitSignal(line), undefined);
});
for (const name of readdirSync(dir).filter((name) =>
  name.startsWith("claude"),
)) {
  test(`limit recogniser: ${name}`, () => {
    const fixture = JSON.parse(readFileSync(join(dir, name), "utf8"));
    assert.match(fixture.note, /source reading/);
    const now = fixture.now ? local(fixture.now) : Date.now();
    const found = fixture.lines
      .map((line: unknown) => claude.limitSignal(JSON.stringify(line), now))
      .filter(Boolean) as LimitSignal[];
    const { expect } = fixture;
    if (!expect) return assert.deepEqual(found, []);
    assert.ok(found.length);
    // The first signal on the stream is the one with the detail.
    assert.deepEqual(JSON.parse(JSON.stringify(found[0])), {
      ...(expect.type && { type: expect.type }),
      ...((expect.resetsLocal || expect.resetsAt) && {
        resetsAt: expect.resetsLocal
          ? local(expect.resetsLocal)
          : expect.resetsAt,
      }),
    });
  });
}

test("which sleep: per-model buckets put the model to sleep, everything else the provider", () => {
  assert.equal(
    claude.limitModel("seven_day_opus", "claude-opus-4"),
    "claude-opus-4",
  );
  assert.equal(
    claude.limitModel("seven_day_opus", "claude-sonnet-4"),
    undefined,
  );
  for (const type of [
    "five_hour",
    "seven_day",
    "seven_day_overage_included",
    "overage",
    "new_thing",
    undefined,
  ])
    assert.equal(claude.limitModel(type, "claude-opus-4"), undefined);
});
test("skill load line and model matching", () => {
  const index = new Map([["canary", "/fixture/canary"]]);
  assert.equal(
    claude.skillLoadLine(["canary"], index),
    "Before doing anything else, read and follow these skill files: /fixture/canary/SKILL.md",
  );
  assert.equal(claude.skillLoadLine([], index), "");
  assert.equal(claude.modelMatches("Fable 5", "claude-fable-5"), true);
});

test("Claude's agent gets its token through setup stdin and its private temp directory, and it names its stop signal", async () => {
  let seen: any;
  const sandcastle = {
    claudeCode: (model: string, options: object) => {
      seen = { model, ...options };
      return { buildPrintCommand: () => ({ command: "native-cli" }) };
    },
  };
  const built = await claude.buildAgent({
    sandcastle: fake(sandcastle),
    model: "m",
    effort: "high",
  });
  assert.equal(seen.model, "m");
  assert.equal(seen.effort, "high");
  // Sandcastle writes every entry of an agent's env into its command line.
  assert.deepEqual(seen.env, { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
  assert.equal(built.setupStdin, "fake-oauth");
  const run = built.agent.buildPrintCommand({} as never).command;
  assert.ok(!run.includes("CLAUDE_CODE_TMPDIR"));
  assert.equal(claude.stopSignal, "SIGTERM");
});
// Sandcastle runs each sandbox command as `sandbox-exec … /bin/sh -c <command>` (or bwrap …),
// so whatever a command holds shows in a process listing while the agent runs.
test(
  "Claude's token reaches its agent's environment but no command line or process listing",
  { timeout: 60_000, skip: sandboxSkip },
  async () => {
    const token = `sk-ant-oat01-${randomBytes(48).toString("base64url")}`;
    const root = mkdtempSync(join(tmpdir(), "toddler-claude-token-"));
    const repo = join(root, "repo");
    const bin = join(root, "bin");
    const listed = join(bin, "listed");
    mkdirSync(bin);
    // Server mode, with the token also declared in the project's .sandcastle/.env.
    const savedLogin = process.env.TODDLER_LOGIN;
    process.env.TODDLER_LOGIN = "server";
    // Stands in for the Claude CLI: reports a digest of the token in its
    // environment, then keeps its process tree alive until the test has
    // listed processes.
    writeFileSync(
      join(bin, "claude"),
      `#!/bin/sh
cat >/dev/null
printf 'TOKEN %s\\n' "$(printf %s "$CLAUDE_CODE_OAUTH_TOKEN" | openssl dgst -sha256 | sed "s/.* //")"
while [ ! -e '${listed}' ]; do sleep 0.1; done
`,
    );
    chmodSync(join(bin, "claude"), 0o755);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    execFileSync("git", [
      "-C",
      repo,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "f",
    ]);
    mkdirSync(join(repo, ".sandcastle"));
    writeFileSync(
      join(repo, ".sandcastle/.env"),
      `CLAUDE_CODE_OAUTH_TOKEN=${token}\n`,
    );
    const commands: string[] = [];
    // The sandbox is built by createBindMountSandboxProvider, whose public type
    // hides the create it was given.
    const base = (await nativeSandbox({
      env: blankedSandboxEnv(),
    })) as unknown as sandcastle.BindMountSandboxProviderConfig;
    const recording = sandcastle.createBindMountSandboxProvider({
      ...base,
      create: async (options) => {
        const handle = await base.create(options);
        return {
          ...handle,
          exec: (command, opts) => {
            commands.push(command);
            return handle.exec(command, opts);
          },
        };
      },
    });
    const path = process.env.PATH;
    let sandbox: sandcastle.Sandbox | undefined;
    try {
      // The sandbox reads the host PATH, which finds the fake CLI, when the sandbox is created.
      process.env.PATH = `${bin}:${path}`;
      try {
        sandbox = await sandcastle.createSandbox({
          cwd: repo,
          branch: "token",
          sandbox: recording,
        });
      } finally {
        process.env.PATH = path;
      }
      const built = await claudeAdapter(async () => token).buildAgent({
        sandcastle,
        model: "claude-fake",
      });
      const early = await sandbox.exec("env");
      assert.ok(!early.stdout.includes(token), "early environment holds token");
      const setup = await sandbox.exec(`umask 077; ${built.setupCommand}`, {
        stdin: built.setupStdin,
      });
      assert.equal(setup.exitCode, 0);
      let reported!: (digest: string) => void;
      const digest = new Promise<string>((resolve) => {
        reported = resolve;
      });
      const running = sandbox.run({
        agent: built.agent,
        prompt: "Reply with OK.",
        maxIterations: 1,
        name: "claude-token",
        logging: {
          type: "file",
          path: join(root, "agent.log"),
          onAgentStreamEvent: (event) => {
            const match =
              event.type === "raw"
                ? /^TOKEN ([0-9a-f]{64})$/.exec(event.line.trim())
                : null;
            if (match) reported(match[1]);
          },
        },
      });
      const given = await Promise.race([
        digest,
        running.then(
          () => undefined,
          () => undefined,
        ),
      ]);
      // The listing holds every process on this computer, other runs'
      // credentials included, so the test counts matches and prints no line.
      const shown = given
        ? execFileSync("/bin/ps", ["-axww", "-o", "args="], {
            encoding: "utf8",
            maxBuffer: 64 * 1024 * 1024,
          })
            .split("\n")
            .filter((line) => line.includes(token)).length
        : undefined;
      writeFileSync(listed, "");
      await running;
      assert.equal(
        given,
        createHash("sha256").update(token).digest("hex"),
        "the agent's CLAUDE_CODE_OAUTH_TOKEN is not the login",
      );
      assert.equal(
        commands.filter((command) => command.includes(token)).length,
        0,
        "a sandbox command line holds the token",
      );
      assert.equal(shown, 0, "the process listing shows the token");
      for (const dir of [repo, sandbox.worktreePath])
        assert.ok(
          !execFileSync("git", ["-C", dir, "remote", "-v"], {
            encoding: "utf8",
          }).includes(token),
        );
      const common = execFileSync(
        "git",
        ["-C", sandbox.worktreePath, "rev-parse", "--git-common-dir"],
        { encoding: "utf8" },
      ).trim();
      // git prints the common dir absolute from a linked worktree, which
      // join would append to the worktree's path.
      for (const config of [
        join(repo, ".git/config"),
        resolve(sandbox.worktreePath, common, "config"),
      ])
        assert.ok(!readFileSync(config, "utf8").includes(token));
    } finally {
      if (savedLogin === undefined) delete process.env.TODDLER_LOGIN;
      else process.env.TODDLER_LOGIN = savedLogin;
      writeFileSync(listed, "");
      await sandbox?.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
test("server-mode renewLogin starts no command", async () => {
  let started = 0;
  const adapter = claudeAdapter(
    async () => "t",
    async () => {},
    async () => {
      started++;
      return true;
    },
  );
  const saved = process.env.TODDLER_LOGIN;
  try {
    process.env.TODDLER_LOGIN = "server";
    assert.equal(await adapter.renewLogin(), false);
    assert.equal(started, 0);
    process.env.TODDLER_LOGIN = "host";
    assert.equal(await adapter.renewLogin(), true);
  } finally {
    if (saved === undefined) delete process.env.TODDLER_LOGIN;
    else process.env.TODDLER_LOGIN = saved;
  }
});
test("a set CLAUDE_CONFIG_DIR reads its own Keychain entry only without a login file", async () => {
  const { claudeCredentials } =
    await import("../../../../src/adapters/providers/claude/login.ts");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "claude-config-"));
  writeFileSync(
    join(dir, ".credentials.json"),
    JSON.stringify({ claudeAiOauth: { accessToken: "from-file" } }),
  );
  let reads = 0;
  const keychain = async () => {
    reads++;
    return JSON.stringify({ claudeAiOauth: { accessToken: "from-keychain" } });
  };
  const saved = process.env.CLAUDE_CONFIG_DIR;
  try {
    process.env.CLAUDE_CONFIG_DIR = dir;
    assert.equal((await claudeCredentials(keychain))?.accessToken, "from-file");
    assert.equal(reads, 0);
    delete process.env.CLAUDE_CONFIG_DIR;
    assert.equal(
      (await claudeCredentials(keychain))?.accessToken,
      "from-keychain",
    );
    assert.equal(reads, 1);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

test("the Keychain entry is named for the config folder Claude Code uses", async () => {
  const { claudeKeychainService } =
    await import("../../../../src/adapters/providers/claude/login.ts");
  // 6fa2ad2a is sha256("/fixture/claude-config") cut to 8 hex digits, computed with shasum.
  assert.equal(
    claudeKeychainService("/fixture/claude-config"),
    "Claude Code-credentials-6fa2ad2a",
  );
  assert.equal(claudeKeychainService(undefined), "Claude Code-credentials");
});

// TODD-68: a usage read that gets HTTP 401 with an expired access token renews at once
// and reads again; it stops Claude only when the renewal fails.
const usageBody = {
  limits: [
    { kind: "weekly_all", percent: 30, resets_at: null },
    {
      kind: "session",
      percent: 20,
      resets_at: new Date(Date.now() + 3_600_000).toISOString(),
    },
  ],
};
async function with401(
  credentials: { expiresAt?: number; refreshTokenExpiresAt?: number },
  renews: boolean,
) {
  const saved = {
    fetch: globalThis.fetch,
    login: process.env.TODDLER_LOGIN,
    command: process.env.CLAUDE_USAGE_TOKEN_COMMAND,
  };
  process.env.TODDLER_LOGIN = "host";
  delete process.env.CLAUDE_USAGE_TOKEN_COMMAND;
  let renewals = 0;
  let reads = 0;
  let renewed = false;
  globalThis.fetch = async () => {
    reads++;
    return renewed
      ? Response.json(usageBody)
      : new Response("", { status: 401 });
  };
  const refused: { login?: string } = {};
  const adapter = claudeAdapter(
    async () => "fake-oauth",
    async () => {},
    async () => {
      renewals++;
      renewed = renews;
      return renews;
    },
    async () => undefined,
    refused,
    async () => credentials,
  );
  const outcome: { reading?: Reading; error?: any } = await adapter
    .readUsage({ quotaTimeoutMs: 5000 } as any)
    .then(
      (reading) => ({ reading }),
      (error) => ({ error }),
    );
  globalThis.fetch = saved.fetch;
  for (const [name, value] of [
    ["TODDLER_LOGIN", saved.login],
    ["CLAUDE_USAGE_TOKEN_COMMAND", saved.command],
  ] as const)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  return { ...outcome, renewals, reads, refused };
}
test("a 401 with an expired access token renews once and reads again", async () => {
  const result = await with401({ expiresAt: Date.now() - 1000 }, true);
  assert.equal(result.renewals, 1);
  assert.equal(result.reads, 2);
  assert.equal(result.reading?.fiveHour?.remainingPercent, 80);
});
test("a 401 with an expired access token that will not renew stops without asking for a sign-in", async () => {
  const result = await with401({ expiresAt: Date.now() - 1000 }, false);
  assert.equal(result.renewals, 1);
  assert.equal(result.reads, 1);
  assert.equal(result.error?.stop.signIn, false);
  assert.match(result.error.message, /expired and would not renew/);
  assert.doesNotMatch(result.error.message, /auth login/);
  assert.equal(result.refused.login, undefined);
});
test("a 401 with a login past its end date asks for a sign-in and tries no renewal", async () => {
  const result = await with401(
    {
      expiresAt: Date.now() - 1000,
      refreshTokenExpiresAt: Date.now() - 1000,
    },
    true,
  );
  assert.equal(result.renewals, 0);
  assert.equal(result.error?.stop.signIn, true);
  assert.match(result.error.message, /login ended/);
});
test("a 401 with an unexpired access token is a refused login that asks for a sign-in", async () => {
  const result = await with401({ expiresAt: Date.now() + 3_600_000 }, true);
  assert.equal(result.renewals, 0);
  assert.equal(result.error?.stop.why, "login refused (revoked)");
  assert.equal(result.error?.stop.signIn, true);
  assert.notEqual(result.refused.login, undefined);
});
