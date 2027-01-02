import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { config, fixture, fillSlots } from "../../runner-fixture.ts";
import { command } from "../../../src/infrastructure/utils/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { NoneForge } from "../../../src/adapters/forge/none.ts";
import type { Config } from "../../../src/domain/config/index.ts";
import type { State } from "../../../src/domain/jobs/index.ts";
import { captureConsole } from "../../capture-console.ts";
import { defaultRoles } from "../../../src/orchestration/finders/index.ts";
import { StageCancelled } from "../../../src/orchestration/stage/index.ts";
import { HostError } from "../../../src/infrastructure/utils/index.ts";

const SECRET = "xyzzy-unsafe-deserialize-in-parseBlob";
const private_ = {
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
  environment: { commit: "c", node: "n", git: "g", macos: "m" },
  evidence: "payload: __proto__ pollution",
  acceptance: ["parseBlob rejects crafted input"],
  handsOn: false,
  adult: false,
  askBefore: "none",
  private: true,
  repro: "exit 1",
};

const disposable: string[] = [];
after(() => {
  for (const dir of disposable) rmSync(dir, { recursive: true, force: true });
});

function repo() {
  const root = mkdtempSync(join(tmpdir(), "security-e2e-"));
  disposable.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  writeFileSync(join(root, ".gitignore"), ".sandcastle/security/\n");
  writeFileSync(join(root, "AGENTS.md"), "# A\n");
  mkdirSync(join(root, ".sandcastle"));
  writeFileSync(join(root, ".sandcastle/config.json"), "{}");
  // toddler init ignores .sandcastle/logs/, so a session's log is not one of the public files the tests read.
  writeFileSync(join(root, ".sandcastle/.gitignore"), "logs/\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("branch", "-M", "main");
  return { root, git };
}

// A runner holding only the security loop over `r`, with no host scanners and a fake agent that reports the private finding.
// `changed` is what `git diff --name-only` reports as changed since the last security commit; `state` seeds the run's state; `crashes` makes the agent exit with an error after its report.
function session(
  r: ReturnType<typeof repo>,
  over: Partial<Config> = {},
  {
    changed,
    state = {},
    stuckScratch = false,
    interrupt = false,
    hostFailure = false,
    crashes = false,
  }: {
    changed?: string[];
    state?: Partial<State>;
    stuckScratch?: boolean;
    interrupt?: boolean;
    hostFailure?: boolean;
    crashes?: boolean;
  } = {},
) {
  let agentRuns = 0;
  const prompts: string[] = [];
  const sandboxes: { cwd: string; baseBranch: string }[] = [];
  const logs: string[] = [];
  const commands: string[] = [];
  const agents: { model: string; effort?: string }[] = [];
  const cli = (model: string, options?: { effort?: string }) => {
    agents.push({ model, effort: options?.effort });
    return {
      model,
      buildPrintCommand: () => ({ command: "cli", stdin: "" }),
    };
  };
  const { runner } = fixture(
    { loops: ["security"], ...over },
    {
      root: r.root,
      state: { repository: config.repository, jobs: {}, ...state },
      git: () => async (file, args, options) =>
        changed && args?.[0] === "diff"
          ? changed.join("\n")
          : command(file, args, options),
      finderRoles: (host) =>
        defaultRoles(host, {
          securityScan: async () => ({ alerts: [], failed: [] }),
        }),
      tracker: new FilesTracker(r.root),
      forge: new NoneForge(r.root),
      sandcastle: {
        codex: cli,
        claudeCode: cli,
        createSandbox: async (options: { cwd: string; baseBranch: string }) => {
          sandboxes.push(options);
          // A host failure while the run stops, after the scratch repository is made stuck.
          if (hostFailure && options.cwd !== r.root) {
            chmodSync(join(options.cwd, ".git"), 0o555);
            runner.control.stop();
            throw new HostError("host failed while stopping");
          }
          return {
            worktreePath: r.root,
            close: async () => ({}),
            exec: async (cmd: string) => {
              commands.push(cmd);
              return {
                exitCode: cmd.startsWith("umask") ? 0 : 1,
                stdout: "",
                stderr: "",
              };
            },
            run: async ({
              prompt,
              logging,
            }: {
              prompt: string;
              logging?: { path: string };
            }) => {
              agentRuns++;
              prompts.push(prompt);
              // A scratch repository whose git folder is read-only cannot be removed.
              if (stuckScratch && sandboxes.at(-1)?.cwd !== r.root)
                chmodSync(join(sandboxes.at(-1)!.cwd, ".git"), 0o555);
              // The run is stopped while the stuck scratch repository is still in place.
              if (interrupt) {
                runner.control.stop();
                throw new StageCancelled("stopped by the run");
              }
              const stdout = `<sandcastle-findings>${JSON.stringify({ findings: [private_] })}</sandcastle-findings>`;
              // Sandcastle's file display creates the log's folder, appends a run delimiter, then the agent's text as it streams.
              // The agent's log holds what it printed, the private details included.
              if (logging) {
                logs.push(logging.path);
                mkdirSync(dirname(logging.path), { recursive: true });
                appendFileSync(
                  logging.path,
                  `\n--- Run started: ${new Date().toISOString()} ---\n${stdout}agent printed ${SECRET}\n`,
                );
              }
              if (crashes) throw new Error("agent exited with code 1");
              return { stdout };
            },
          };
        },
      },
    },
  );
  const unstick = () => {
    const scratch = sandboxes.at(-1)?.cwd;
    if (!scratch || scratch === r.root) return;
    chmodSync(join(scratch, ".git"), 0o755);
    rmSync(scratch, { recursive: true, force: true });
  };
  const run = async () => {
    const stdout = captureConsole("log");
    const stderr = captureConsole("error");
    try {
      const tracked: Promise<void>[] = [];
      await fillSlots(runner, "main", (p) => tracked.push(p));
      await Promise.all(tracked);
    } finally {
      stdout.restore();
      stderr.restore();
    }
    return [...stdout.lines, ...stderr.lines].join("\n");
  };
  return {
    runner,
    run,
    runs: () => agentRuns,
    prompts,
    sandboxes,
    commands,
    agents,
    unstick,
    logs,
  };
}

const tracked = (r: ReturnType<typeof repo>) =>
  execFileSync("git", ["ls-files", "-co", "--exclude-standard"], {
    cwd: r.root,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);

test("through the runner, a private finding stays out of public files and logs; a person is asked with no details", async () => {
  const r = repo();
  const s = session(r);
  const logs = await s.run();
  assert.equal(s.runs(), 1);
  const files = tracked(r).filter((f) => !f.startsWith(".sandcastle/security"));
  const everything = files.map((f) => readFileSync(join(r.root, f), "utf8"));
  for (const text of [logs, ...everything])
    for (const secret of [SECRET, "parseBlob", "__proto__", "src/blob.ts"])
      assert.ok(!text.includes(secret), `leaked ${secret}`);
  // The agent's own log is kept after the session, with the private details masked out of it.
  const agentLogs = readdirSync(join(r.root, ".sandcastle/logs"));
  assert.equal(agentLogs.length, 1);
  const agentLog = readFileSync(
    join(r.root, ".sandcastle/logs", agentLogs[0]!),
    "utf8",
  );
  assert.match(agentLog, /agent printed/);
  assert.ok(!agentLog.includes(SECRET));
  const handoff = files.find((f) => f.includes("/issues/"));
  assert.ok(handoff, "a hand-off issue was written");
  const text = readFileSync(join(r.root, handoff), "utf8");
  assert.match(text, /private security disclosure needs a person/);
  assert.match(text, /labels:.*adult/);
  // Details are only in the gitignored file, which git does not see.
  const local = join(r.root, ".sandcastle/security/private.jsonl");
  assert.match(readFileSync(local, "utf8"), /parseBlob/);
  assert.ok(!tracked(r).some((f) => f.startsWith(".sandcastle/security")));
  assert.ok(s.runner.store.state.lastThreatModel);
});

test("without private advisories the loop stops for a person, now and in later runs", async () => {
  const r = repo();
  const first = session(r, { forge: "none" });
  const logs = await first.run();
  assert.match(logs, /private disclosure is unavailable/i);
  assert.ok(!logs.includes("parseBlob"));
  assert.ok(existsSync(join(r.root, ".sandcastle/security/private.jsonl")));
  // A later run sees the pending file and starts no agent.
  const later = session(
    r,
    { forge: "none" },
    { state: { lastThreatModel: undefined } },
  );
  const again = await later.run();
  assert.equal(later.runs(), 0);
  assert.match(again, /private disclosure is pending/);
  assert.ok(!again.includes("parseBlob"));
});

test("a later session's prompt cannot carry an earlier private finding", async () => {
  const r = repo();
  await session(r).run();
  const later = session(r, {}, { state: { lastThreatModel: undefined } });
  await later.run();
  assert.equal(later.runs(), 1);
  for (const p of later.prompts) assert.ok(!p.includes(SECRET));
});

test("the weekly red team runs in a scratch repository, never the project", async () => {
  const r = repo();
  const s = session(
    r,
    {},
    {
      state: {
        lastThreatModel: new Date(Date.now() + 1e9).toISOString(),
        securityCommit: "x",
      },
    },
  );
  const logs = await s.run();
  assert.equal(s.runs(), 1);
  assert.match(
    s.prompts[0]!,
    /disposable scratch repository at .*toddler-redteam-/,
  );
  assert.ok(s.runner.store.state.lastRedTeam);
  assert.ok(!s.prompts[0]!.includes(r.root));
  const scratch = /(\/\S*toddler-redteam-[^\s`'"]*?)[.,;:]?(?=\s|$)/m.exec(
    s.prompts[0]!,
  )?.[1];
  assert.ok(scratch, "the prompt names the scratch repository");
  assert.equal(existsSync(scratch), false, "the scratch repository is removed");
  // The session's sandbox is the scratch repository on the base branch, never the project.
  // The agent's own sandbox is the scratch repository on the base branch; replays may open others.
  assert.equal(s.sandboxes[0]!.cwd, scratch);
  assert.equal(s.sandboxes[0]!.baseBranch, "main");
  void logs;
});

test("the red team installs nothing in its empty scratch repository", async () => {
  const r = repo();
  const s = session(
    r,
    { install: "npm ci" },
    {
      state: {
        lastThreatModel: new Date(Date.now() + 1e9).toISOString(),
        securityCommit: "x",
      },
    },
  );
  await s.run();
  assert.equal(s.runs(), 1);
  assert.ok(!s.commands.includes("npm ci"));
});

test("a sensitive session does not block the due threat model and red team", async () => {
  const r = repo();
  const s = session(
    r,
    { securityPaths: ["src/"] },
    { changed: ["src/a.ts"], state: { securityCommit: "x" } },
  );
  await s.run();
  await s.run();
  await s.run();
  assert.ok(s.runs() >= 2);
});

// A security session gets the security role's skills, model and effort (spec 20), never the testing role's skills or a pin set only on the review role.
test("a security session links the security role's skills and runs on its model and effort", async () => {
  const r = repo();
  const s = session(r, {
    providers: ["claude"],
    roles: {
      ...config.roles,
      security: {
        ...config.roles.security,
        models: { ...config.roles.security.models, claude: "security-pin" },
        efforts: { claude: "high" },
      },
    },
  });
  await s.run();
  assert.equal(s.runs(), 1);
  assert.deepEqual(s.agents, [{ model: "security-pin", effort: "high" }]);
  const setup = s.commands.find((c) => c.startsWith("umask"))!;
  const linked = [...setup.matchAll(/\.claude\/skills\/"'([^']+)'/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(linked, config.roles.security.skills);
});

// A removal failure is a filesystem error, which the run classifies as it would any other.
const removalErrors = ["ENOTEMPTY", "EACCES", "EPERM"];

test("a red-team scratch repository that will not go fails the run, and the slot is released", async () => {
  const r = repo();
  const s = session(
    r,
    {},
    {
      state: {
        lastThreatModel: new Date(Date.now() + 1e9).toISOString(),
        securityCommit: "x",
      },
      stuckScratch: true,
    },
  );
  try {
    await assert.rejects(s.run(), (error: NodeJS.ErrnoException) =>
      removalErrors.includes(error.code ?? ""),
    );
    assert.equal(s.runner.activity.finding, false);
  } finally {
    s.unstick();
  }
});

test("an interruption with a stuck scratch repository keeps the removal failure and releases the slot", async () => {
  const r = repo();
  const s = session(
    r,
    {},
    {
      state: {
        lastThreatModel: new Date(Date.now() + 1e9).toISOString(),
        securityCommit: "x",
      },
      stuckScratch: true,
      interrupt: true,
    },
  );
  try {
    await assert.rejects(s.run(), (error: NodeJS.ErrnoException) =>
      removalErrors.includes(error.code ?? ""),
    );
    assert.equal(s.runner.activity.finding, false);
  } finally {
    s.unstick();
  }
});

test("an interruption with a host failure and a stuck scratch repository keeps the host failure and releases the slot", async () => {
  const r = repo();
  const s = session(
    r,
    {},
    {
      state: {
        lastThreatModel: new Date(Date.now() + 1e9).toISOString(),
        securityCommit: "x",
      },
      stuckScratch: true,
      hostFailure: true,
    },
  );
  try {
    await assert.rejects(s.run(), HostError);
    assert.equal(s.runner.activity.finding, false);
  } finally {
    s.unstick();
  }
});

// What the vault masks of the private finding: its title, steps, actual behaviour, evidence, acceptance, file and symbol.
const details = [
  SECRET,
  "send a crafted blob to parseBlob",
  "parseBlob executes attacker input",
  "payload: __proto__ pollution",
  "parseBlob rejects crafted input",
  "src/blob.ts",
  "parseBlob",
];
// What the log keeps: the sort of flaw, not where it is or how to reach it.
const kept = [`"kind":"vulnerability"`, `"severity":"high"`, `"rule":"deser"`];

// Spec 20, security role: an unpublished vulnerability's details never appear in logs, so a session's own log is masked through the vault before it is kept.
test("a security session's own log keeps no private finding's details", async () => {
  const r = repo();
  const s = session(r);
  await s.run();
  assert.equal(s.logs.length, 1);
  const log = readFileSync(s.logs[0]!, "utf8");
  assert.match(log, /<sandcastle-findings>/);
  for (const detail of details)
    assert.ok(!log.includes(detail), `the log kept ${detail}`);
  for (const sort of kept)
    assert.ok(log.includes(sort), `the log lost ${sort}`);
});

test("a failed security session's log is masked of the private details an earlier run stored", async () => {
  const r = repo();
  await session(r).run();
  const later = session(
    r,
    {},
    { state: { lastThreatModel: undefined }, crashes: true },
  );
  const logs = await later.run();
  assert.match(logs, /\[security\] stopped: agent exited with code 1/);
  assert.equal(later.logs.length, 1);
  const log = readFileSync(later.logs[0]!, "utf8");
  assert.match(log, /<sandcastle-findings>/);
  for (const detail of details)
    assert.ok(!log.includes(detail), `the log kept ${detail}`);
});
