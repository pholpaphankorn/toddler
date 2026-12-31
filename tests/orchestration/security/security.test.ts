import test from "node:test";
import { savedPrompt } from "../../../src/infrastructure/utils/index.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, fillSlots } from "../../runner-fixture.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { NoneForge } from "../../../src/adapters/forge/none.ts";
import {
  securityDecide,
  securityPass,
  securityRole,
  type SecurityPick,
} from "../../../src/orchestration/finders/index.ts";
import { deliverFinding } from "../../../src/orchestration/finding-gate/index.ts";
import { captureConsole } from "../../capture-console.ts";
import { selectLoops } from "../../../src/domain/config/index.ts";
import type { Finding } from "../../../src/domain/findings/index.ts";
import {
  PrivateVault,
  assertDisposable,
  createScratch,
  routeSecurity,
  runScans,
  scanners,
  securityPrompt,
  type Exec,
  type Scanner,
} from "../../../src/orchestration/security/index.ts";

const SECRET = "xyzzy-unsafe-deserialize-in-parseBlob";
const env = { commit: "c", node: "n", git: "g", macos: "m" };
const finding = (over: Partial<Finding> = {}): Finding => ({
  title: SECRET,
  kind: "vulnerability",
  severity: "high",
  fingerprint: {
    role: "security",
    rule: "deser",
    file: "src/blob.ts",
    symbol: "parseBlob",
  },
  steps: ["send a crafted blob to parseBlob"],
  expected: { path: "AGENTS.md", quote: "Input is validated." },
  actual: "parseBlob executes attacker input",
  environment: env,
  evidence: "payload: __proto__ pollution",
  acceptance: ["parseBlob rejects crafted input"],
  handsOn: false,
  adult: false,
  askBefore: "none",
  private: true,
  ...over,
});
const hardening = finding({
  title: "Pin the base image digest",
  kind: "hardening",
  private: false,
  fingerprint: {
    role: "security",
    rule: "pin",
    file: "Dockerfile",
    symbol: "FROM",
  },
  actual: "The base image tag floats.",
  evidence: "FROM node:22",
  steps: ["read the Dockerfile"],
  acceptance: ["The base image is pinned."],
});

function repo() {
  const root = mkdtempSync(join(tmpdir(), "security-"));
  const git = (...a: string[]) =>
    execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  writeFileSync(join(root, ".gitignore"), ".sandcastle/security/\n");
  writeFileSync(join(root, "AGENTS.md"), "# A\n");
  mkdirSync(join(root, ".sandcastle"));
  writeFileSync(join(root, ".sandcastle/config.json"), "{}");
  git("add", ".");
  git("commit", "-qm", "base");
  git("branch", "-M", "main");
  return { root, git };
}

// Routes findings, then hands what is shared to the real gate and the files tracker; returns every file the tracker wrote.
async function file(
  advisories: boolean,
  findings: Finding[],
  vault = new PrivateVault(),
) {
  const r = repo();
  const localFile = join(r.root, ".sandcastle/security/private.md");
  mkdirSync(join(r.root, ".sandcastle/security"), { recursive: true });
  const routed = routeSecurity(findings, {
    advisories,
    file: localFile,
    isIgnored: (f) => {
      try {
        execFileSync("git", ["check-ignore", "-q", f], { cwd: r.root });
        return true;
      } catch {
        return false;
      }
    },
    append: (f, text) => appendFileSync(f, text),
    vault,
  });
  const runner = fixture(
    { loops: ["security"] },
    {
      root: r.root,
      tracker: new FilesTracker(r.root),
      forge: new NoneForge(r.root),
    },
  ).runner;
  await deliverFinding(
    {
      state: runner.store.state,
      tracker: runner.outage.tracker,
      config: runner.project.config,
      forge: runner.outage.forge,
      now: () => Date.now(),
      runId: "run",
      save: () => {},
      agent: routed.shared,
      role: "security",
    },
    undefined,
    r.git("rev-parse", "HEAD"),
    "main",
    new AbortController().signal,
  );
  const issuesText = r
    .git("ls-files", ".sandcastle")
    .split("\n")
    .filter((p) => p.includes("issues/"))
    .map((p) => ({ p, text: readFileSync(join(r.root, p), "utf8") }));
  return { ...r, routed, localFile, issuesText, vault };
}

test("security is a loop a config can enable", () => {
  assert.deepEqual(selectLoops(["security"], []), ["security"]);
});

test("a private finding reaches no public issue; only a detail-free adult hand-off does", async () => {
  const out = await file(true, [finding(), hardening]);
  const all = out.issuesText.map((i) => i.text).join("\n");
  for (const secret of [SECRET, "parseBlob", "__proto__", "src/blob.ts"])
    assert.ok(!all.includes(secret), `public issue leaks ${secret}`);
  assert.match(all, /Pin the base image digest/);
  const handoff = out.issuesText.find((i) =>
    i.text.includes("private security disclosure needs a person"),
  );
  assert.ok(handoff);
  assert.match(handoff.text, /labels:.*adult/);
  assert.equal(out.routed.stop, undefined);
  assert.match(readFileSync(out.localFile, "utf8"), /parseBlob/);
});

test("without advisories the details stay in the gitignored file and the loop stops", async () => {
  const out = await file(false, [finding()]);
  assert.match(out.routed.stop!, /person must arrange private disclosure/);
  assert.ok(!out.routed.stop!.includes("parseBlob"));
  assert.match(readFileSync(out.localFile, "utf8"), /parseBlob/);
  assert.equal(
    out.git("status", "--porcelain", "--", ".sandcastle/security"),
    "",
  );
  assert.ok(!out.issuesText.some((i) => i.text.includes("parseBlob")));
});

test("with nowhere gitignored to keep details nothing is written and the loop stops", () => {
  const written: string[] = [];
  const routed = routeSecurity([finding()], {
    advisories: true,
    file: "/x/private.md",
    isIgnored: () => false,
    append: (_f, t) => written.push(t),
    vault: new PrivateVault(),
  });
  assert.deepEqual(written, []);
  assert.deepEqual(routed.shared, []);
  assert.ok(routed.stop);
});

test("a finding not marked public is never public, whatever else it says", () => {
  for (const odd of [
    finding({ private: undefined }),
    finding({ private: false, kind: "vulnerability" }),
  ]) {
    const routed = routeSecurity([odd], {
      advisories: true,
      file: "f",
      isIgnored: () => true,
      append: () => {},
      vault: new PrivateVault(),
    });
    assert.ok(routed.shared.every((f) => f.handsOn && f.adult));
  }
});

test("the vault keeps private details out of prompts and logs", () => {
  const vault = new PrivateVault();
  vault.add(finding());
  assert.throws(
    () => vault.guard(savedPrompt(`please look at ${SECRET}`)),
    /Private/,
  );
  assert.equal(vault.redact(`log: ${SECRET}`), "log: [private]");
  assert.throws(
    () =>
      securityPrompt(
        undefined,
        { reason: "sensitive", files: [`a/${SECRET}.ts`] },
        vault,
      ),
    /Private/,
  );
});

// Spec 20: an unpublished vulnerability's details stay out of logs, including where it is and how its fix is checked.
test("the vault masks a private finding's file, symbol and acceptance in logs, as whole names", () => {
  const vault = new PrivateVault();
  vault.add(finding());
  assert.equal(
    vault.redact(
      "Read(./src/blob.ts:12) parseBlob(x) parseBlob rejects crafted input",
    ),
    "Read(./[private]:12) [private](x) [private]",
  );
  // Another file or name that merely starts the same way is left alone.
  assert.equal(
    vault.redact("src/blob.tsx parseBlobs myparseBlob"),
    "src/blob.tsx parseBlobs myparseBlob",
  );
  // The sort of flaw stays.
  assert.equal(
    vault.redact(`"kind":"vulnerability","severity":"high","rule":"deser"`),
    `"kind":"vulnerability","severity":"high","rule":"deser"`,
  );
});

test("a line naming the symbol is masked whole, even inside the JSON of a findings block", () => {
  const vault = new PrivateVault();
  const quoted = finding({ title: 'Unsafe "eval" in parseBlob handler' });
  vault.add(quoted);
  const log = `<sandcastle-findings>${JSON.stringify({ findings: [quoted] })}</sandcastle-findings>`;
  const masked = vault.redact(log);
  for (const piece of ["eval", "handler", "executes attacker", "rejects"])
    assert.ok(!masked.includes(piece), `the log kept ${piece}`);
});

test("prompts may still name the file and symbol, but never an acceptance line", () => {
  const vault = new PrivateVault();
  vault.add(finding());
  assert.doesNotThrow(() =>
    securityPrompt(
      undefined,
      { reason: "sensitive", files: ["src/blob.ts", "src/parseBlob.ts"] },
      vault,
    ),
  );
  assert.throws(
    () => vault.guard(savedPrompt("make sure parseBlob rejects crafted input")),
    /Private/,
  );
});

test("a one- or two-letter symbol is not masked across the log", () => {
  const vault = new PrivateVault();
  vault.add(
    finding({
      fingerprint: {
        role: "security",
        rule: "r",
        file: "src/a.ts",
        symbol: "x",
      },
    }),
  );
  assert.equal(vault.redact("x = 1 in src/a.ts"), "x = 1 in [private]");
});

test("the weekly prompt covers the four questions, STRIDE and the data flows", () => {
  const prompt = securityPrompt(
    undefined,
    { reason: "threat-model" },
    new PrivateVault(),
  );
  const expected = [
    "What are we working on?",
    "What can go wrong?",
    "What are we going to do about it?",
    "Did we do a good enough job?",
    "Spoofing",
    "Tampering",
    "Repudiation",
    "Information disclosure",
    "Denial of service",
    "Elevation of privilege",
    "Issue text and comments: tracker → host → agent prompts",
    "Run logs and verify output: sandbox → host logs → later prompts",
    "Timing history: host → local files",
    "Findings: agent output → host gate → tracker or forge",
    "Forge credentials: host → push and pull request calls",
  ];
  for (const text of expected) assert.ok(prompt.includes(text), text);
});

const exec: Exec = async (command) => ({
  code: 1,
  stdout:
    command === "npm"
      ? JSON.stringify({ vulnerabilities: { lodash: { severity: "high" } } })
      : command === "gitleaks"
        ? JSON.stringify([
            {
              RuleID: "aws-key",
              File: "a.env",
              Secret: "AKIA-REAL-SECRET",
              StartLine: 3,
            },
          ])
        : "not json",
});

// A run's security decision and session pass, made the way the role makes them: the decision from the host's scans, then the pass.
async function pass(over: Record<string, unknown> = {}) {
  const r = repo();
  const calls: string[] = [];
  const f = fixture({ loops: ["security"] }, { root: r.root }).runner;
  // The weekly red team is not due at the pass time, so a quiet run stays quiet.
  f.store.state.lastRedTeam = new Date(
    Date.parse("2026-01-10T00:00:00Z"),
  ).toISOString();
  let now = Date.parse("2026-01-10T00:00:00Z");
  const scanned = await runScans(scanners, exec, r.root);
  const base = {
    state: f.store.state,
    clock: () => now,
    commit: "c1",
    vault: new PrivateVault(),
    to: {
      advisories: true,
      file: "f",
      isIgnored: () => true,
      append: () => {},
      vault: new PrivateVault(),
    },
    agent: async (prompt: string) => {
      calls.push(prompt);
      return `<sandcastle-findings>{"findings":[]}</sandcastle-findings>`;
    },
    verify: async () => true,
    ...over,
  };
  return {
    calls,
    state: f.store.state,
    run: async (
      extra: {
        now?: number;
        changed?: string[];
        pick?: SecurityPick;
        scratch?: string;
      } = {},
    ) => {
      if (extra.now !== undefined) now = extra.now;
      const { now: _now, changed = [], pick, ...rest } = extra;
      const chosen =
        pick ??
        securityDecide(
          f.store.state,
          { alerts: scanned.alerts, changed },
          ["src/proxy.ts"],
          new Set(),
          now,
        );
      if (!chosen) return { due: undefined, shared: [] };
      return securityPass({ ...base, ...rest, pick: chosen } as never);
    },
  };
}

test("scans run on the host without an agent; the secret itself never reaches the prompt", async () => {
  const r = repo();
  const made = fixture(
    { loops: ["security"] },
    {
      root: r.root,
      finderRoles: (host) => [
        securityRole(host, () => runScans(scanners, exec, r.root)),
      ],
    },
  );
  const prompts: string[] = [];
  made.fakeStage.run = async (request) => {
    prompts.push(request.prompt);
    return {
      log: "",
      sha: "base",
      stdout: `<sandcastle-findings>{"findings":[]}</sandcastle-findings>`,
      verification: "",
    };
  };
  const quiet = captureConsole("error");
  const tracked: Promise<void>[] = [];
  try {
    await fillSlots(made.runner, "main", (p) => tracked.push(p));
    await Promise.all(tracked);
  } finally {
    quiet.restore();
  }
  assert.deepEqual(quiet.lines, ["[security] scan semgrep failed"]);
  assert.equal(prompts.length, 1);
  assert.ok(!prompts[0]!.includes("AKIA-REAL-SECRET"));
  assert.match(prompts[0]!, /lodash/);
});

test("a session starts only for new alerts, sensitive changes or the weekly threat model", async () => {
  const p = await pass();
  p.state.lastThreatModel = "2026-01-09T00:00:00.000Z";
  await p.run();
  // Same alerts, nothing sensitive, threat model done: quiet.
  assert.equal(
    (await p.run({ now: Date.parse("2026-01-11T00:00:00Z") })).due,
    undefined,
  );
  assert.equal(p.calls.length, 1);
  const sensitive = await p.run({
    now: Date.parse("2026-01-11T00:00:00Z"),
    changed: ["src/proxy.ts"],
  });
  assert.equal(sensitive.due?.reason, "sensitive");
  const weekly = await p.run({ now: Date.parse("2026-01-18T00:00:00Z") });
  assert.equal(weekly.due?.reason, "threat-model");
});

test("a session's mark is its completion time, for the threat model and the red team alike", async () => {
  const start = Date.parse("2026-01-10T00:00:00Z");
  const twoHours = 2 * 60 * 60_000;
  let clockAt = start;
  const p = await pass({
    clock: () => clockAt,
    agent: async () => {
      clockAt += twoHours;
      return `<sandcastle-findings>{"findings":[]}</sandcastle-findings>`;
    },
  });
  await p.run({
    pick: { session: { reason: "threat-model" }, key: "threat-model" },
  });
  assert.equal(
    p.state.lastThreatModel,
    new Date(start + twoHours).toISOString(),
  );
  const scratch = createScratch();
  try {
    await p.run({
      pick: { session: { reason: "red-team" }, key: "red-team" },
      scratch,
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  assert.equal(
    p.state.lastRedTeam,
    new Date(start + 2 * twoHours).toISOString(),
  );
});

test("an agent finding the host cannot verify is not filed", async () => {
  const bad = hardening;
  const p = await pass({
    agent: async () =>
      `<sandcastle-findings>${JSON.stringify({ findings: [bad] })}</sandcastle-findings>`,
    verify: async () => false,
  });
  assert.deepEqual((await p.run()).shared, []);
});

test("red-team runs only in a marked scratch folder outside the project with no remote", () => {
  const r = repo();
  const scratch = createScratch();
  assert.doesNotThrow(() => assertDisposable(scratch, r.root, () => []));
  assert.throws(() => assertDisposable(r.root, r.root, () => []), /refused/);
  assert.throws(
    () => assertDisposable(mkdtempSync(join(tmpdir(), "x-")), r.root, () => []),
    /not marked/,
  );
  assert.throws(
    () => assertDisposable(scratch, r.root, () => ["origin"]),
    /remote/,
  );
  assert.ok(existsSync(join(scratch, ".git")));
  assert.ok(readdirSync(scratch).includes(".toddler-disposable"));
});

test("default scanner parsers keep no secret and mark only dependencies as published", () => {
  const [npm, leaks] = scanners as [Scanner, Scanner, Scanner];
  assert.equal(
    npm.parse(
      JSON.stringify({ vulnerabilities: { a: { severity: "low" } } }),
    )[0]!.published,
    true,
  );
  const alert = leaks.parse(
    JSON.stringify([
      { RuleID: "k", File: "f", Secret: "S3CR3T", StartLine: 1 },
    ]),
  )[0]!;
  assert.equal(alert.published, false);
  assert.ok(!JSON.stringify(alert).includes("S3CR3T"));
});

test("a rule or path name alone never blocks a prompt, but a stored private detail does after a reload", () => {
  const vault = new PrivateVault();
  vault.add(
    finding({
      fingerprint: {
        role: "security",
        rule: "Tampering",
        file: "src/proxy.ts",
        symbol: "x",
      },
    }),
  );
  assert.doesNotThrow(() =>
    securityPrompt(undefined, { reason: "threat-model" }, vault),
  );
  assert.doesNotThrow(() =>
    securityPrompt(
      undefined,
      { reason: "sensitive", files: ["src/proxy.ts"] },
      vault,
    ),
  );
  const later = new PrivateVault();
  later.load(`${JSON.stringify(finding())}\nnot json\n`);
  assert.throws(() => later.guard(savedPrompt(`see ${SECRET}`)), /Private/);
});

test("sensitive changes seen alongside new alerts are still reviewed on a later session", async () => {
  const p = await pass();
  p.state.securityCommit = "c0";
  const first = await p.run({ changed: ["src/proxy.ts"] });
  assert.equal(first.due?.reason, "findings");
  assert.equal(p.state.securityCommit, "c0");
  const second = await p.run({ changed: ["src/proxy.ts"] });
  assert.equal(second.due?.reason, "sensitive");
  assert.equal(p.state.securityCommit, "c1");
});
