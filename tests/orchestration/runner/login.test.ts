import test from "node:test";
import assert from "node:assert/strict";
import { config, fixture, issue, usage } from "../../runner-fixture.ts";
import { fakeClock } from "../../fakes.ts";
import { Quotas } from "../../../src/domain/quota/index.ts";
import { StageFailure } from "../../../src/orchestration/runner/index.ts";
import { renewBeforeStage } from "../../../src/orchestration/runner/agents/logins.ts";
import { providerAdapters } from "../../../src/adapters/providers/index.ts";
import type { Config, Provider } from "../../../src/domain/config/index.ts";
import { withConsole } from "../../capture-console.ts";

const { claude, codex } = providerAdapters;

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
  overrides?: Partial<Config>;
}) {
  const overrides: Partial<Config> = {
    ...(options.providers ? { providers: options.providers } : {}),
    ...options.overrides,
  };
  const clock = fakeClock();
  const quotas = new Quotas({ ...config, ...overrides }, async () => usage(50));
  quotas.now = () => clock.now();
  const waits: number[] = [];
  quotas.checkLogin = async (provider) => {
    if (!(options.healthy?.(waits.length) ?? []).includes(provider))
      throw new Error("not signed in");
  };
  const { runner, state, events, tracker, fakeStage, interrupt } = fixture(
    overrides,
    { quotas, clock },
  );
  tracker.issues = async () => [issue(1)];
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    waits.push(ms);
    return wait(ms, signal);
  };
  const failing = { ...options.failing };
  const ran: string[] = [];
  const renewed: string[] = [];
  const impl = fakeStage.impl;
  fakeStage.impl = async (job, provider, role, prompt) => {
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
    quotas.loginSleep(provider, "no login");
  return {
    runner,
    state,
    events,
    ran,
    renewed,
    waits,
    quotas,
    tracker,
    clock,
    interrupt,
  };
}

function logged<T>(run: () => Promise<T>) {
  return withConsole("log", run);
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
  assert.deepEqual(result.loginSleeping, []);
});

test("a failed renewal puts the provider to sleep and the job runs on the other one", async () => {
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
    lines.includes("[login] codex sleeping: login expired; run codex login"),
  );
  assert.deepEqual(result.loginSleeping, [
    { provider: "codex", command: "codex login" },
  ]);
});

test("a second login failure after a renewal puts the provider to sleep too", async () => {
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
  assert.equal(result.loginSleeping?.[0].provider, "codex");
});

test("two parallel stages failing on login together share one renewal and both retry", async () => {
  let failures = 0;
  let release!: () => void;
  const bothFailed = new Promise<void>((resolve) => (release = resolve));
  const { runner, state, ran, renewed, tracker } = loginRun({
    providers: ["codex"],
    failing: { codex: 2 },
    onFailure: () => {
      if (++failures === 2) release();
    },
  });
  tracker.issues = async () => [
    issue(1, [
      runner.project.config.issueLabel,
      runner.project.config.parallelLabel,
    ]),
    issue(2, [
      runner.project.config.issueLabel,
      runner.project.config.parallelLabel,
    ]),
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
  assert.deepEqual(result.loginSleeping, []);
});

test("the summary lists still-sleeping providers with their sign-in command", async () => {
  const { runner } = loginRun({
    noLogin: ["claude"],
    healthy: () => [],
  });
  const { result } = await logged(() => runner.run("main"));
  const { summarize } = await import("../../../src/domain/outcome/index.ts");
  assert.ok(
    summarize(result).lines.includes(
      "Sleeping for login: claude (run claude auth login)",
    ),
  );
});

test("a login sleep ends on the quota timer once the host login check passes", async () => {
  const { runner, state, ran, waits } = loginRun({
    providers: ["codex"],
    failing: { codex: 2 },
    // Signed in again after the first sleep.
    healthy: (waited) => (waited >= 1 ? ["codex"] : []),
  });
  const { result, lines } = await logged(() => runner.run("main"));
  assert.ok(waits.length >= 1);
  assert.ok(lines.includes("[login] codex woke"));
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].failedStages, 0);
  assert.equal(ran.at(-1), "codex review");
  assert.deepEqual(result.loginSleeping, []);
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
    const { runner, ran, renewed } = loginRun({
      overrides: { stageTimeoutMinutes: minutes },
    });
    providerAdapters.codex.loginLeft = async () => left;
    await runner.run("main");
    assert.equal(ran[0], "codex implementation");
    assert.equal(renewed.includes("codex"), expected);
  }
});

// Issue 249's live smoke starts its stages without the runner, and handed Claude a stored access token that had expired hours before: the stage got HTTP 401.
test("an expired Claude login is renewed before a stage started outside the runner", async () => {
  for (const renewal of [true, false]) {
    let renewals = 0;
    providerAdapters.claude.loginLeft = async () => -14 * 3_600_000;
    providerAdapters.claude.renewLogin = async () => (renewals++, renewal);
    const { result } = await logged(() =>
      renewBeforeStage(new Map(), "claude", 15),
    );
    assert.equal(renewals, 1);
    assert.equal(result, renewal);
  }
});

test("a failed Codex renewal before the stage puts Codex to sleep and the run goes on with Claude", async () => {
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
  assert.ok(lines.includes("[login] claude woke"));
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(ran[0], "claude implementation");
  assert.deepEqual(result.loginSleeping, []);
});

test("server-mode Claude login sleep names both token variables, Codex carries on", async () => {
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
    const line = lines.find((l) => l.startsWith("[login] claude sleeping"))!;
    assert.match(line, names);
    assert.ok(!line.includes("claude auth login"));
    assert.ok(ran.length > 0 && ran.every((r) => r.startsWith("codex")));
    const { summarize } = await import("../../../src/domain/outcome/index.ts");
    const summary = summarize(result).lines.find((l) =>
      l.startsWith("Sleeping for login"),
    )!;
    assert.match(summary, names);
    assert.ok(!summary.includes("claude auth login"));
  } finally {
    if (saved === undefined) delete process.env.TODDLER_LOGIN;
    else process.env.TODDLER_LOGIN = saved;
  }
});

test("every provider sleeping sleeps with no limit and resumes when one wakes", async () => {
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
  assert.deepEqual(result.loginSleeping, [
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
    JSON.stringify({
      claudeAiOauth: {
        accessToken: "expired-token",
        expiresAt: Date.now() - 1000,
      },
    }),
  );
  const { runner, state, ran, quotas, waits, clock, interrupt } = loginRun({
    providers: ["claude"],
  });
  // A host login check that renews the expired access token, as a working renewal does.
  let renewedOnHost = false;
  quotas.checkLogin = async () => void (renewedOnHost = true);
  // The read's own renewal fails here, so the stop and its recheck are what lift it.
  const renewal = providerAdapters.claude.renewLogin;
  providerAdapters.claude.renewLogin = async () => false;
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
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    if (waits.length > 5 && !renewedOnHost) interrupt();
    return wait(ms, signal);
  };
  try {
    const { result, lines } = await logged(() => runner.run("main"));
    assert.ok(
      lines.some(
        (line) =>
          line.startsWith("[login] claude sleeping: access token expired") &&
          !line.includes("auth login"),
      ),
    );
    assert.ok(lines.includes("[login] claude woke"));
    assert.equal(ran[0], "claude implementation");
    assert.equal(state.jobs[1].status, "approved");
    assert.deepEqual(result.loginSleeping, []);
  } finally {
    providerAdapters.claude.renewLogin = renewal;
    globalThis.fetch = saved.fetch;
    if (saved.home === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved.home;
  }
});

test("a codex login sleep names toddler login codex in server mode, codex login otherwise", () => {
  const before = process.env.TODDLER_LOGIN;
  try {
    for (const [mode, command] of [
      ["server", "toddler login codex"],
      ["host", "codex login"],
    ]) {
      process.env.TODDLER_LOGIN = mode;
      const quotas = new Quotas({} as any, async () => usage(50));
      quotas.loginSleep("codex", "login expired");
      assert.equal(quotas.loginSleeps()[0].command, command);
    }
  } finally {
    if (before === undefined) delete process.env.TODDLER_LOGIN;
    else process.env.TODDLER_LOGIN = before;
  }
});
