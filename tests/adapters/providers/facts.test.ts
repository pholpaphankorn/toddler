// Pins the facts each provider adapter states, which replaced the provider-name comparisons that spec 11 forbids outside src/adapters/providers. The expected values are the ones the comparisons gave before the move.
import test from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { claudeAdapter } from "../../../src/adapters/providers/claude/index.ts";
import { codexAdapter } from "../../../src/adapters/providers/codex/index.ts";
import { providerAdapters } from "../../../src/adapters/providers/index.ts";
import type { ProviderAdapter } from "../../../src/adapters/providers/adapter.ts";
import { readOnlyProvider } from "../../../src/orchestration/planning/gate.ts";
import { hostOnlyVariables } from "../../../src/infrastructure/sandbox/agent.ts";
import { features, type Inputs } from "../../../src/domain/timing/model.ts";

const codex = codexAdapter(async () => "fake-auth");
const claude = claudeAdapter(async () => "fake-token");

// Runs `fn` with TODDLER_LOGIN set to `mode`, then puts the variable back.
function withLoginMode<T>(mode: string | undefined, fn: () => T): T {
  const before = process.env.TODDLER_LOGIN;
  if (mode === undefined) delete process.env.TODDLER_LOGIN;
  else process.env.TODDLER_LOGIN = mode;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.TODDLER_LOGIN;
    else process.env.TODDLER_LOGIN = before;
  }
}

test("a Codex login renews before a stage when it cannot cover the stage timeout; Claude renews within two hours", () => {
  assert.equal(codex.loginNeedMs(30), 30 * 60_000);
  assert.equal(claude.loginNeedMs(30), 2 * 3_600_000);
  assert.equal(codex.failedRenewalStops, true);
  assert.equal(claude.failedRenewalStops, false);
});

test("Claude refuses read-only scoring; Codex runs it with its own read-only flag", () => {
  assert.equal(claude.readOnlyScoring, false);
  assert.equal(codex.readOnlyScoring, true);
  assert.deepEqual(codex.readOnlyFlags, {
    bypass: "--dangerously-bypass-approvals-and-sandbox",
    readOnly: "--sandbox read-only",
  });
  assert.deepEqual(claude.readOnlyFlags, {
    bypass: "--dangerously-skip-permissions",
    readOnly: "--tools= ",
  });
  assert.equal(claude.label, "Claude");
  assert.equal(codex.label, "Codex");
});

test("the timing model's provider feature is 1 for Codex and 0 for Claude", () => {
  const inputs = (provider: string): Inputs => ({
    text: "",
    taskType: "fix",
    complexity: 1,
    expectedLines: 1,
    openQuestions: 0,
    labels: [],
    provider,
  });
  const last = (provider: string) => features(1, inputs(provider)).at(-1);
  assert.equal(last("codex"), 1);
  assert.equal(last("claude"), 0);
  assert.equal(last("unknown"), 0);
  assert.equal(codex.timingFeature, 1);
  assert.equal(claude.timingFeature, 0);
});

test("each provider states its model hosts and its session folder", () => {
  assert.deepEqual(claude.hosts, ["api.anthropic.com", "platform.claude.com"]);
  assert.deepEqual(codex.hosts, ["chatgpt.com", "auth.openai.com"]);
  assert.equal(codex.sessionRoot(), join(homedir(), ".codex/sessions"));
  assert.equal(claude.sessionRoot(), join(homedir(), ".claude/projects"));
});

test("the host-only variables are each provider's keys and every forge's token names", () => {
  const names = hostOnlyVariables();
  for (const name of [
    "CODEX_HOME",
    "OPENAI_API_KEY",
    "CLAUDE_CONFIG_DIR",
    "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GITLAB_TOKEN",
  ])
    assert.ok(names.includes(name), name);
});

test("Codex has no login sleep case of its own; Claude states one that asks for a sign-in", async () => {
  assert.equal(await codex.stopCase(), undefined);
  const stop = await claudeAdapter(
    async () => "fake-token",
    undefined,
    undefined,
    undefined,
    undefined,
    async () => undefined,
  ).stopCase();
  assert.equal(typeof stop?.why, "string");
  assert.equal(typeof stop?.signIn, "boolean");
});

test("a sign-in note says run, except Claude in server mode, which names the setup token", () => {
  assert.equal(
    withLoginMode(undefined, () => codex.signInVerb()),
    "run ",
  );
  assert.equal(
    withLoginMode(undefined, () => claude.signInVerb()),
    "run ",
  );
  assert.equal(
    withLoginMode("server", () => claude.signInVerb()),
    "",
  );
});

test("host sign-in runs the provider's own sign-in command", () => {
  const ran: string[] = [];
  withLoginMode(undefined, () => {
    claude.signInWith((entry) => ran.push(entry.command));
    codex.signInWith((entry) => ran.push(entry.command));
  });
  assert.deepEqual(ran, ["claude", "codex"]);
});

test("the read-only provider is the first configured one whose adapter states it, and a made-up third provider counts once its adapter is registered", () => {
  assert.equal(
    readOnlyProvider(["claude", "codex"], providerAdapters),
    "codex",
  );
  assert.equal(readOnlyProvider(["claude"], providerAdapters), undefined);
  // A made-up provider is an adapter and a registry row: nothing else names it.
  const acme: ProviderAdapter = {
    ...codex,
    label: "Acme",
    readOnly: true,
  };
  assert.equal(
    readOnlyProvider(["claude", "acme"], { ...providerAdapters, acme }),
    "acme",
  );
});

test("loginWarning and loginLifetime say nothing for Codex, whose login the doctor reads elsewhere", async () => {
  assert.equal(await codex.loginWarning(), undefined);
  assert.equal(await codex.loginLifetime(), undefined);
});
