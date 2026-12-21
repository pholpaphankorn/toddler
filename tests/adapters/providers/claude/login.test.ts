// Owns Claude login tests; leaves adapter and usage coverage to sibling tests.
import test from "node:test";
import assert from "node:assert/strict";
import { providerAdapters } from "../../../../src/adapters/providers/index.ts";
import { claudeRenew } from "../../../../src/adapters/providers/claude/login.ts";

const { claude } = providerAdapters;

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
  const { claudeAdapter } =
    await import("../../../../src/adapters/providers/claude/index.ts");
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
  const { claudeAdapter } =
    await import("../../../../src/adapters/providers/claude/index.ts");
  const { LoginError } =
    await import("../../../../src/adapters/providers/shared.ts");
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

// TODD-68: host mode warns when under three days of the login are left, from its end date only.
test("a login with two days left warns with its end date; one with a week does not", async () => {
  const { claudeLoginEndWarning } =
    await import("../../../../src/adapters/providers/claude/login.ts");
  const now = Date.UTC(2026, 11, 16, 12);
  const warning = claudeLoginEndWarning(
    { refreshTokenExpiresAt: now + 2 * 86_400_000 },
    now,
  );
  assert.match(warning ?? "", /ends Dec 18 2026 \(2 day\(s\) left\)/);
  assert.equal(
    claudeLoginEndWarning({ refreshTokenExpiresAt: now + 7 * 86_400_000 }, now),
    undefined,
  );
  assert.equal(claudeLoginEndWarning({}, now), undefined);
});
test("doctor's setup token note warns in the month before a year from the file's last change", async () => {
  const { claudeSetupTokenNote } =
    await import("../../../../src/adapters/providers/claude/login.ts");
  const { mkdtempSync, writeFileSync, utimesSync, rmSync } =
    await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "setup-token-"));
  try {
    const file = join(dir, "token");
    writeFileSync(file, "placeholder", { mode: 0o600 });
    const now = Date.now();
    const env = { CLAUDE_CODE_OAUTH_TOKEN_FILE: file };
    for (const [days, level] of [
      [100, "OK  "],
      [340, "WARN"],
    ] as const) {
      const at = new Date(now - days * 86_400_000);
      utimesSync(file, at, at);
      const note = await claudeSetupTokenNote(env, now);
      assert.ok(note?.startsWith(level), `${days} days: ${note}`);
      assert.match(note ?? "", new RegExp(`${days} days ago`));
    }
    assert.equal(await claudeSetupTokenNote({}, now), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
