import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, usage, stub } from "./runner-fixture.ts";
import { Quotas } from "../src/quota.ts";
import { StageFailure } from "../src/runner.ts";
import { providerAdapters } from "../src/providers/index.ts";
import { claudeRenew } from "../src/providers/claude/login.ts";
import type { Provider } from "../src/config/index.ts";

const { claude, codex } = providerAdapters;

test("claude loginSignal matches authentication_failed and a 401 result, nothing else", () => {
  const lines = [
    {
      type: "system",
      subtype: "api_retry",
      error_status: 401,
      error: "authentication_failed",
    },
    {
      type: "assistant",
      error: "authentication_failed",
      message: { content: [] },
    },
    {
      type: "result",
      subtype: "success",
      is_error: true,
      api_error_status: 401,
    },
  ].map((line) => JSON.stringify(line));
  for (const line of lines) assert.equal(claude.loginSignal(line), true);
  for (const line of [
    "not json",
    JSON.stringify({ type: "result", api_error_status: 500 }),
    JSON.stringify({ type: "system", subtype: "init" }),
    JSON.stringify({ api_error: "usage_limit_reached" }),
  ])
    assert.equal(claude.loginSignal(line), false);
});

test("codex loginSignal matches the refresh failure on error and turn.failed lines", () => {
  const message = "Your access token could not be refreshed. Please log out.";
  assert.equal(
    codex.loginSignal(JSON.stringify({ type: "error", message })),
    true,
  );
  assert.equal(
    codex.loginSignal(
      JSON.stringify({ type: "turn.failed", error: { message } }),
    ),
    true,
  );
  for (const line of [
    "not json",
    JSON.stringify({ type: "turn.started" }),
    JSON.stringify({ type: "error", message: "You’ve hit your usage limit" }),
  ])
    assert.equal(codex.loginSignal(line), false);
});

test("a claude renewal counts only when the Keychain expiresAt moved later", async () => {
  const run = (before: number | undefined, after: number | undefined) => {
    const reads = [before, after];
    return claudeRenew(
      async () => reads.shift(),
      async () => {},
    );
  };
  assert.equal(await run(100, 100), false);
  assert.equal(await run(100, 50), false);
  assert.equal(await run(100, undefined), false);
  assert.equal(await run(100, 200), true);
  assert.equal(
    await claudeRenew(
      async () => 100,
      async () => {
        throw new Error("claude failed");
      },
    ),
    false,
  );
});

// Found on a real run with Claude Code 2.1.336: `claude auth status` exits 0 and
// reports `loggedIn: true` for a stored login whose access token expired days
// ago, and does not renew it. A login stop lifted on that check, the next usage
// read got HTTP 401 and Claude was stopped again, on every recheck.
test("claude's host login check fails for an expired login unless a renewal moved its expiry", async () => {
  const { claudeAdapter } = await import("../src/providers/claude/index.ts");
  const hour = 3_600_000;
  const check = async (left: number | undefined, renews: boolean) => {
    const renewals: string[] = [];
    const adapter = claudeAdapter(
      async () => "token",
      async () => {},
      async () => {
        renewals.push("renew");
        return renews;
      },
      async () => left,
    );
    const passed = await adapter.checkLogin().then(
      () => true,
      () => false,
    );
    return { passed, renewed: renewals.length };
  };
  assert.deepEqual(await check(-40 * hour, false), {
    passed: false,
    renewed: 1,
  });
  assert.deepEqual(await check(-40 * hour, true), {
    passed: true,
    renewed: 1,
  });
  assert.deepEqual(await check(3 * hour, false), { passed: true, renewed: 0 });
  assert.deepEqual(await check(undefined, false), {
    passed: true,
    renewed: 0,
  });
});

// Found on a real run: the stored Claude login was revoked hours before it
// would expire. `claude auth status` still passed, so the login stop lifted every
// two minutes and the next usage read got HTTP 401 again; Claude stages started
// in between failed with "OAuth token revoked".
test("after a usage read refuses claude's login, the host login check fails until the stored login changes", async () => {
  const { claudeAdapter } = await import("../src/providers/claude/index.ts");
  const { LoginError } = await import("../src/providers/shared.ts");
  let stored = "revoked-token";
  const adapter = claudeAdapter(
    async () => stored,
    async () => {},
    async () => false,
    async () => 3 * 3_600_000,
  );
  const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
  const saved = globalThis.fetch;
  globalThis.fetch = async (_url, init) =>
    new Headers(init?.headers).get("Authorization") === "Bearer revoked-token"
      ? new Response("", { status: 401 })
      : Response.json({
          limits: [
            { kind: "session", percent: 50, resets_at: resetsAt },
            { kind: "weekly_all", percent: 50, resets_at: resetsAt },
          ],
        });
  const config = { quotaTimeoutMs: 5_000 } as Parameters<
    typeof adapter.readUsage
  >[0];
  const passes = () =>
    adapter.checkLogin().then(
      () => true,
      () => false,
    );
  try {
    assert.equal(await passes(), true);
    await assert.rejects(adapter.readUsage(config), LoginError);
    assert.equal(await passes(), false);
    stored = "new-sign-in";
    assert.equal(await passes(), true);
    await adapter.readUsage(config);
  } finally {
    globalThis.fetch = saved;
  }
});

// Found on a real run with Claude Code 2.1.336: `claude auth status` left an
// expired access token as it was; one print-mode request renewed it.
test("an expired claude login is renewed with one minimal request; a live one only gets a status call", async () => {
  const { mkdtempSync, writeFileSync, readFileSync, chmodSync, existsSync } =
    await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "claude-config-"));
  const bin = mkdtempSync(join(tmpdir(), "claude-bin-"));
  const calls = join(bin, "calls");
  const later = Date.now() + 8 * 3_600_000;
  // A stand-in `claude`: records where and how it ran; a print-mode request renews the stored login.
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh
printf '%s|%s\\n' "$PWD" "$*" >> "${calls}"
if [ "$1" = "-p" ]; then
  printf '{"claudeAiOauth":{"accessToken":"renewed","expiresAt":${later}}}' > "$CLAUDE_CONFIG_DIR/.credentials.json"
fi
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  const saved = { path: process.env.PATH, home: process.env.CLAUDE_CONFIG_DIR };
  process.env.PATH = `${bin}:${saved.path}`;
  process.env.CLAUDE_CONFIG_DIR = home;
  const login = (expiresAt: number) =>
    writeFileSync(
      join(home, ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken: "old", expiresAt } }),
    );
  const ran = () =>
    readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split("|"));
  try {
    login(Date.now() - 40 * 3_600_000);
    assert.equal(await claudeRenew(), true);
    const [[folder, args]] = ran();
    assert.match(args, /^-p Reply with OK\. --model claude-haiku-5-5 --tools /);
    assert.match(folder, /toddler-renew-/);
    assert.equal(existsSync(folder), false);
    writeFileSync(calls, "");
    login(Date.now() + 3_600_000);
    assert.equal(await claudeRenew(), false);
    assert.deepEqual(
      ran().map(([, args]) => args),
      ["auth status"],
    );
  } finally {
    process.env.PATH = saved.path;
    if (saved.home === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved.home;
  }
});

const loginFailure = () => {
  const error = new StageFailure(
    "exited with code 1",
    undefined,
    undefined,
    true,
  );
  error.login = true;
  return error;
};

// A real Quotas on the fake clock; `healthy` says which providers' host login check passes right now.
function loginRun(options: {
  providers?: Provider[];
  // Provider -> how many of its stages fail on login.
  failing?: Partial<Record<Provider, number>>;
  renewal?: Partial<Record<Provider, boolean>>;
  healthy?: (waits: number) => Provider[];
  noLogin?: Provider[];
  onFailure?: () => void;
}) {
  const { runner, state, events } = fixture(
    options.providers ? { providers: options.providers } : {},
  );
  runner.tracker.issues = async () => [issue(1)];
  const waits: number[] = [];
  const wait = runner.clock.wait;
  runner.clock.wait = async (ms, signal) => {
    waits.push(ms);
    return wait(ms, signal);
  };
  const quotas = new Quotas(runner.config, async () => usage(50));
  quotas.now = () => runner.clock.now();
  quotas.checkLogin = async (provider) => {
    if (!(options.healthy?.(waits.length) ?? []).includes(provider))
      throw new Error("not signed in");
  };
  runner.scheduler.quotas = quotas;
  const failing = { ...options.failing };
  const ran: string[] = [];
  const renewed: string[] = [];
  const impl = stub(runner).impl;
  stub(runner).impl = async (job, provider, role, prompt) => {
    ran.push(`${provider} ${role}`);
    if (failing[provider]) {
      failing[provider]!--;
      options.onFailure?.();
      throw loginFailure();
    }
    return impl(job, provider, role, prompt);
  };
  for (const provider of ["codex", "claude"] as Provider[])
    providerAdapters[provider].renewLogin = async () => {
      renewed.push(provider);
      return options.renewal?.[provider] ?? true;
    };
  for (const provider of ["codex", "claude"] as Provider[])
    providerAdapters[provider].loginLeft = async () => undefined;
  for (const provider of options.noLogin ?? [])
    quotas.loginStop(provider, "no login");
  return { runner, state, events, ran, renewed, waits, quotas };
}

async function logged<T>(run: () => Promise<T>) {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => void lines.push(args.join(" "));
  try {
    return { result: await run(), lines };
  } finally {
    console.log = log;
  }
}
const originals = {
  codex: codex.renewLogin,
  claude: claude.renewLogin,
  codexLeft: codex.loginLeft,
  claudeLeft: claude.loginLeft,
};
test.afterEach(() => {
  providerAdapters.codex.loginLeft = originals.codexLeft;
  providerAdapters.claude.loginLeft = originals.claudeLeft;
  providerAdapters.codex.renewLogin = originals.codex;
  providerAdapters.claude.renewLogin = originals.claude;
});

test("a login failure gets one renewal and a passing retry that costs nothing", async () => {
  const { runner, state, ran, renewed } = loginRun({ failing: { codex: 1 } });
  const { result, lines } = await logged(() => runner.run("main"));
  assert.deepEqual(renewed, ["codex"]);
  assert.equal(ran[0], "codex implementation");
  assert.equal(ran[1], "codex implementation");
  assert.equal(state.jobs[1].failedStages, 0);
  assert.equal(state.jobs[1].attention, undefined);
  assert.ok(lines.includes("[login] codex renewed"));
  assert.deepEqual(result.loginStopped, []);
});

test("a failed renewal stops the provider and the job runs on the other one", async () => {
  const { runner, state, ran, renewed } = loginRun({
    failing: { codex: 9 },
    renewal: { codex: false },
    healthy: () => [],
  });
  const { result, lines } = await logged(() => runner.run("main"));
  assert.deepEqual(renewed, ["codex"]);
  assert.deepEqual(ran.slice(0, 2), [
    "codex implementation",
    "claude implementation",
  ]);
  assert.equal(state.jobs[1].failedStages, 0);
  assert.equal(state.jobs[1].attention, undefined);
  assert.ok(
    lines.includes("[login] codex stopped: login expired; run codex login"),
  );
  assert.deepEqual(result.loginStopped, [
    { provider: "codex", command: "codex login" },
  ]);
});

test("a second login failure after a renewal stops the provider too", async () => {
  const { runner, ran, renewed } = loginRun({
    failing: { codex: 2 },
    healthy: () => [],
  });
  const { result } = await logged(() => runner.run("main"));
  assert.deepEqual(renewed, ["codex"]);
  assert.deepEqual(ran.slice(0, 3), [
    "codex implementation",
    "codex implementation",
    "claude implementation",
  ]);
  assert.equal(result.loginStopped?.[0].provider, "codex");
});

test("two parallel stages failing on login together share one renewal and both retry", async () => {
  let failures = 0;
  let release!: () => void;
  const bothFailed = new Promise<void>((resolve) => (release = resolve));
  const { runner, state, ran, renewed } = loginRun({
    providers: ["codex"],
    failing: { codex: 2 },
    onFailure: () => {
      if (++failures === 2) release();
    },
  });
  runner.tracker.issues = async () => [
    issue(1, [runner.config.parallelLabel]),
    issue(2, [runner.config.parallelLabel]),
  ];
  providerAdapters.codex.renewLogin = async () => {
    renewed.push("codex");
    await bothFailed;
    return true;
  };
  const { result } = await logged(() => runner.run("main"));
  assert.deepEqual(renewed, ["codex"]);
  assert.ok(ran.filter((r) => r === "codex implementation").length >= 4);
  assert.equal(state.jobs[1].failedStages, 0);
  assert.equal(state.jobs[2].failedStages, 0);
  assert.deepEqual(result.loginStopped, []);
});

test("the summary lists still-stopped providers with their sign-in command", async () => {
  const { runner } = loginRun({
    noLogin: ["claude"],
    healthy: () => [],
  });
  const { result } = await logged(() => runner.run("main"));
  const { summarize } = await import("../src/outcome.ts");
  assert.ok(
    summarize(result).lines.includes(
      "Login stopped: claude (run claude auth login)",
    ),
  );
});

test("a login stop lifts on the quota timer once the host login check passes", async () => {
  const { runner, state, ran, waits } = loginRun({
    providers: ["codex"],
    failing: { codex: 2 },
    // Signed in again after the first sleep.
    healthy: (waited) => (waited >= 1 ? ["codex"] : []),
  });
  const { result, lines } = await logged(() => runner.run("main"));
  assert.ok(waits.length >= 1);
  assert.ok(lines.includes("[login] codex stop lifted"));
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].failedStages, 0);
  assert.equal(ran.at(-1), "codex review");
  assert.deepEqual(result.loginStopped, []);
});

test("a login with under 2 h left is renewed before the stage; one with more is not", async () => {
  const hour = 3_600_000;
  for (const [left, expected] of [
    [hour, true],
    [3 * hour, false],
  ] as const) {
    const { runner, ran, renewed } = loginRun({});
    providerAdapters.codex.loginLeft = async () => left;
    await runner.run("main");
    assert.equal(ran[0], "codex implementation");
    assert.equal(renewed.includes("codex"), expected);
  }
});

test("Codex renews when it has less than the stage timeout left, not the 2 h Claude uses", async () => {
  const hour = 3_600_000;
  for (const [left, minutes, expected] of [
    [2.5 * hour, 180, true],
    [1.5 * hour, 60, false],
  ] as const) {
    const { runner, ran, renewed } = loginRun({});
    runner.config.stageTimeoutMinutes = minutes;
    providerAdapters.codex.loginLeft = async () => left;
    await runner.run("main");
    assert.equal(ran[0], "codex implementation");
    assert.equal(renewed.includes("codex"), expected);
  }
});

test("a failed Codex renewal before the stage stops Codex and the run goes on with Claude", async () => {
  const { runner, ran, renewed } = loginRun({ renewal: { codex: false } });
  providerAdapters.codex.loginLeft = async () => 1000;
  await runner.run("main");
  assert.equal(renewed[0], "codex");
  assert.equal(ran[0], "claude implementation");
});

test("a provider with no login at startup lifts the same way", async () => {
  const { runner, state, ran } = loginRun({
    providers: ["claude"],
    noLogin: ["claude"],
    healthy: (waited) => (waited >= 1 ? ["claude"] : []),
  });
  const { result, lines } = await logged(() => runner.run("main"));
  assert.ok(lines.includes("[login] claude stop lifted"));
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(ran[0], "claude implementation");
  assert.deepEqual(result.loginStopped, []);
});

test("server-mode Claude login stop names both token variables, Codex carries on", async () => {
  const saved = process.env.TODDLER_LOGIN;
  process.env.TODDLER_LOGIN = "server";
  try {
    const start = await logged(async () =>
      loginRun({ noLogin: ["claude"], healthy: () => [] }),
    );
    const { runner, ran } = start.result;
    const run = await logged(() => runner.run("main"));
    const result = run.result;
    const lines = [...start.lines, ...run.lines];
    const names = /CLAUDE_CODE_OAUTH_TOKEN\b.*CLAUDE_CODE_OAUTH_TOKEN_FILE/;
    const line = lines.find((l) => l.startsWith("[login] claude stopped"))!;
    assert.match(line, names);
    assert.ok(!line.includes("claude auth login"));
    assert.ok(ran.length > 0 && ran.every((r) => r.startsWith("codex")));
    const { summarize } = await import("../src/outcome.ts");
    const summary = summarize(result).lines.find((l) =>
      l.startsWith("Login stopped"),
    )!;
    assert.match(summary, names);
    assert.ok(!summary.includes("claude auth login"));
  } finally {
    if (saved === undefined) delete process.env.TODDLER_LOGIN;
    else process.env.TODDLER_LOGIN = saved;
  }
});

test("every provider stopped sleeps with no limit and resumes when one lifts", async () => {
  const { runner, state, ran, waits } = loginRun({
    noLogin: ["codex", "claude"],
    // Many sleeps pass before claude signs in again.
    healthy: (waited) => (waited >= 6 ? ["claude"] : []),
  });
  const { result } = await logged(() => runner.run("main"));
  assert.ok(waits.length >= 6);
  assert.equal(state.jobs[1].status, "approved");
  assert.ok(ran.every((entry) => entry.startsWith("claude")));
  assert.deepEqual(result.stop, { kind: "no-available-issues" });
  assert.deepEqual(result.loginStopped, [
    { provider: "codex", command: "codex login" },
  ]);
});

// Spec 12 (overnight runs): an expired Claude access token must not keep Claude
// stopped all night. Found on a real run: the stored login had expired, so every
// usage read got HTTP 401, Claude stayed "unverified", never got a stage, and the
// renewal before a stage never ran.
test("an expired login found by a usage read is renewed by the host login check, and the provider works again", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "claude-config-"));
  writeFileSync(
    join(home, ".credentials.json"),
    JSON.stringify({ claudeAiOauth: { accessToken: "expired-token" } }),
  );
  const { runner, state, ran, quotas, waits } = loginRun({
    providers: ["claude"],
  });
  // A host login check that renews the expired access token, as a working renewal does.
  let renewedOnHost = false;
  quotas.checkLogin = async () => void (renewedOnHost = true);
  quotas.read = (provider, config) =>
    providerAdapters[provider].readUsage(config);
  const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
  const saved = {
    fetch: globalThis.fetch,
    home: process.env.CLAUDE_CONFIG_DIR,
  };
  globalThis.fetch = async () =>
    renewedOnHost
      ? Response.json({
          limits: [
            { kind: "session", percent: 50, resets_at: resetsAt },
            { kind: "weekly_all", percent: 50, resets_at: resetsAt },
          ],
        })
      : new Response("", { status: 401 });
  process.env.CLAUDE_CONFIG_DIR = home;
  // Without a host login check every read fails and the run would sleep forever; end it instead.
  const wait = runner.clock.wait;
  runner.clock.wait = async (ms, signal) => {
    if (waits.length > 5 && !renewedOnHost) runner.interrupted = true;
    return wait(ms, signal);
  };
  try {
    const { result, lines } = await logged(() => runner.run("main"));
    assert.ok(
      lines.includes(
        "[login] claude stopped: login expired; run claude auth login",
      ),
    );
    assert.ok(lines.includes("[login] claude stop lifted"));
    assert.equal(ran[0], "claude implementation");
    assert.equal(state.jobs[1].status, "approved");
    assert.deepEqual(result.loginStopped, []);
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.home === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved.home;
  }
});

test("a codex login stop names toddler login codex in server mode, codex login otherwise", () => {
  const before = process.env.TODDLER_LOGIN;
  try {
    for (const [mode, command] of [
      ["server", "toddler login codex"],
      ["host", "codex login"],
    ]) {
      process.env.TODDLER_LOGIN = mode;
      const quotas = new Quotas({} as any, async () => usage(50));
      quotas.loginStop("codex", "login expired");
      assert.equal(quotas.loginStops()[0].command, command);
    }
  } finally {
    if (before === undefined) delete process.env.TODDLER_LOGIN;
    else process.env.TODDLER_LOGIN = before;
  }
});
