import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxSkip } from "../../native-sandbox.ts";

// Intent: `toddler plan` and `toddler run` keep their flags, their output and what each one starts while the file
// that wires them is split (spec 24, item 6). Each test runs the real command line in its own process, so the
// arguments, the exit code and the signal handlers are the real ones.
const main = fileURLToPath(new URL("../../../src/main.ts", import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "toddler-commands-")));
after(() => rmSync(scratch, { recursive: true, force: true }));

const bin = join(scratch, "bin");
const home = join(scratch, "home");
const temp = join(scratch, "tmp");
const claudeDir = join(scratch, "claude-config");
const codexDir = join(scratch, "codex-home");
for (const dir of [bin, home, temp, claudeDir, codexDir]) mkdirSync(dir);
const tool = (name: string, body: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};
// Stand-ins for the two agent command lines: signed in, and never asked to work (no test here starts a stage).
for (const name of ["claude", "codex"])
  tool(
    name,
    `if [ "$1" = --version ]; then echo "stand-in ${name} 0.0.0"; else echo "signed in"; fi`,
  );
// A usage read with `left`% left in every window.
const usageTool = (name: string, left: number) =>
  tool(
    name,
    `printf '{"observedAt":%s000,"allowed":null,"fiveHour":{"remainingPercent":${left},"resetsAt":null},"weekly":{"remainingPercent":${left},"resetsAt":null},"weeklyByModel":{}}\\n' "$(date +%s)"`,
  );
usageTool("usage", 90);
// Stand-in logins in their own folders, so no command reads a real login.
writeFileSync(
  join(claudeDir, ".credentials.json"),
  JSON.stringify({
    claudeAiOauth: {
      accessToken: "stand-in-claude-token",
      expiresAt: Date.now() + 8 * 3600_000,
    },
  }),
);
const jwt = (exp: number) =>
  `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.sig`;
writeFileSync(
  join(codexDir, "auth.json"),
  JSON.stringify({
    auth_mode: "chatgpt",
    tokens: { access_token: jwt(Math.floor(Date.now() / 1000) + 8 * 3600) },
    last_refresh: new Date().toISOString(),
  }),
);
// A usage command is handed to a shell, and the temp folder's path may hold a space or a quote.
const inShell = (name: string) =>
  `'${join(bin, name).replaceAll("'", `'\\''`)}'`;
const usage = inShell("usage");
const env = {
  PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
  HOME: home,
  TMPDIR: temp,
  TZ: "UTC",
  CLAUDE_CONFIG_DIR: claudeDir,
  CODEX_HOME: codexDir,
  CLAUDE_USAGE_COMMAND: usage,
  CODEX_USAGE_COMMAND: usage,
};
// A folder for what toddler shares across this computer's projects. No disk floor, so a run here does the same however
// little space this computer has free.
const machineAt = (dir: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ diskFloorGb: 0 }));
  return dir;
};
// Where the stand-in home keeps it.
const machine = machineAt(join(home, ".config/toddler"));

let projects = 0;
// A project with no forge and file issues: one open issue per title given.
function project(issues: string[] = []) {
  const repo = join(scratch, `project-${++projects}`);
  mkdirSync(join(repo, ".sandcastle/specs/1-commands/issues"), {
    recursive: true,
  });
  writeFileSync(
    join(repo, ".sandcastle/config.json"),
    JSON.stringify({
      forge: "none",
      issues: "files",
      verify: "true",
      roles: { implementation: { skills: [] }, review: { skills: [] } },
    }),
  );
  writeFileSync(
    join(repo, ".sandcastle/.gitignore"),
    ".env\nlogs/\nworktrees/\nstate.json\nstate.json.tmp\nrunner.lock\n",
  );
  writeFileSync(
    join(repo, ".sandcastle/specs/1-commands/spec.md"),
    "---\ntitle: Commands\nlabels: []\nstatus: open\n---\n# Commands\n",
  );
  issues.forEach((title, i) =>
    writeFileSync(
      join(
        repo,
        `.sandcastle/specs/1-commands/issues/${i + 1}-${title.toLowerCase().replaceAll(" ", "-")}.md`,
      ),
      `---\ntitle: ${title}\nlabels: [toddler]\nblocked_by: []\nparent: 1\nstatus: open\n---\n## What to build\n\n${title}\n\n## Acceptance criteria\n\n- [ ] done\n`,
    ),
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Commands");
  git("config", "user.email", "commands@example.invalid");
  git("add", "-A");
  git("commit", "-q", "-m", "Project");
  return repo;
}

// Runs a command line in the project, with `more` added to the environment, and resolves once it exits. Its own
// session has no terminal, so the end-of-run bell reaches nobody. That session is also its own process group: when the
// test is cut short (its time limit), the whole group is ended, and the wait for it to close goes on, so no command
// outlives the suite.
function inProject(
  cut: AbortSignal,
  repo: string,
  more: Record<string, string>,
  [program, ...args]: string[],
) {
  return new Promise<{ code: number | null; out: string; err: string }>(
    (resolve, reject) => {
      const child = spawn(program, args, {
        cwd: repo,
        env: { ...env, ...more },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const end = () => {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch (error) {
          // ESRCH: the group has already gone.
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      };
      cut.addEventListener("abort", end, { once: true });
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      child.on("error", reject);
      child.on("close", (code) => {
        cut.removeEventListener("abort", end);
        resolve({ code, out, err });
      });
    },
  );
}
const toddler = (cut: AbortSignal, repo: string, ...args: string[]) =>
  inProject(cut, repo, {}, [process.execPath, main, ...args]);
const logs = (repo: string) => {
  try {
    return readdirSync(join(repo, ".sandcastle/logs"));
  } catch {
    return [];
  }
};

const lockOf = (repo: string) => join(repo, ".sandcastle/runner.lock");
const stateOf = (repo: string) => join(repo, ".sandcastle/state.json");
// The timing files of the projects whose history other projects may borrow.
const shared = (): string[] => {
  try {
    return JSON.parse(readFileSync(join(machine, "projects.json"), "utf8"));
  } catch {
    return [];
  }
};

test("toddler plan prints the next stage of a ready issue and starts nothing", async (t) => {
  const repo = project(["Ready work"]);
  const { code, out, err } = await toddler(t.signal, repo, "plan");
  assert.equal(code, 0, err);
  assert.match(
    out,
    /^Next stages \(ranking: balanced\)\n  #1 Ready work: implementation → /m,
  );
  assert.deepEqual(logs(repo), [], "no run log and no timing history");
  assert.equal(existsSync(lockOf(repo)), false);
  assert.equal(existsSync(stateOf(repo)), false);
  assert.ok(
    !shared().some((path) => path.startsWith(repo)),
    "a plan does not offer the project's history to other projects",
  );
});

test("toddler plan --json prints the plan as data", async (t) => {
  const repo = project(["Ready work"]);
  const { code, out, err } = await toddler(t.signal, repo, "plan", "--json");
  assert.equal(code, 0, err);
  const plan = JSON.parse(out);
  assert.deepEqual(
    plan.next.map((next: { issue: number; title: string; stage: string }) => [
      next.issue,
      next.title,
      next.stage,
    ]),
    [[1, "Ready work", "implementation"]],
  );
  assert.deepEqual(Object.keys(plan.quotas).sort(), ["claude", "codex"]);
});

// Intent: toddler plan works where `ps` cannot start. macOS refuses to start the setuid `ps` inside any sandbox, even
// one that allows everything; such a sandbox cannot start inside another, so this runs only on a Mac's host.
test(
  "toddler plan inside a macOS sandbox, where ps cannot start, prints what it prints outside",
  {
    skip:
      process.platform !== "darwin" ? "sandbox-exec is macOS's" : sandboxSkip,
  },
  async (t) => {
    const repo = project(["Ready work"]);
    // Providers with equal quota are picked at random, so codex has more here, and its own machine folder holds this
    // reading instead of the 90% one the other tests share.
    usageTool("usage-codex-ahead", 95);
    const more = {
      TODDLER_HOME: machineAt(join(scratch, "machine-codex-ahead")),
      CODEX_USAGE_COMMAND: inShell("usage-codex-ahead"),
    };
    const plan = [process.execPath, main, "plan"];
    const outside = await inProject(t.signal, repo, more, plan);
    assert.equal(outside.code, 0, outside.err);
    assert.match(outside.out, /#1 Ready work: implementation → codex /);
    const inside = await inProject(t.signal, repo, more, [
      "sandbox-exec",
      "-p",
      "(version 1)(allow default)",
      ...plan,
    ]);
    assert.deepEqual(inside, outside);
  },
);

// A `toddler run` also starts its real sandbox before the loop looks for work, so the runs that reach the loop are
// skipped where a sandbox cannot start.
test(
  "toddler run with no open issue ends at once: exit 0, a finished run log, the timing history, no lock",
  { skip: sandboxSkip },
  async (t) => {
    const repo = project();
    const { code, out, err } = await toddler(t.signal, repo, "run");
    assert.equal(code, 0, err);
    assert.equal(
      out,
      "Stopped: no available issues.\nLanded this run: none\nWaiting on you: none\nNeeds attention: none\n",
    );
    const names = logs(repo);
    const runLogs = names.filter((name) => /^run-.*\.log$/.test(name));
    assert.equal(runLogs.length, 1);
    assert.deepEqual(
      names.filter((name) => !runLogs.includes(name)),
      ["timing.jsonl"],
      "no summary file without --for",
    );
    const log = readFileSync(join(repo, ".sandcastle/logs", runLogs[0]), "utf8")
      .trimEnd()
      .split("\n");
    assert.match(
      log[0],
      / toddler \S+ pid \d+ providers codex,claude base main$/,
    );
    assert.match(log.at(-1)!, / run ended: no available issues$/);
    assert.deepEqual(
      readFileSync(join(repo, ".sandcastle/logs/timing.jsonl"), "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line).event),
      ["run-start", "run-end"],
    );
    assert.equal(existsSync(lockOf(repo)), false);
    assert.deepEqual(
      shared().filter((path) => path.startsWith(repo)),
      [join(repo, ".sandcastle/logs/timing.jsonl")],
      "a run offers the project's history to other projects",
    );
  },
);

test(
  "toddler run --for ends at the deadline without starting a stage that cannot fit, and writes the summary",
  { skip: sandboxSkip },
  async (t) => {
    const repo = project(["Ready work"]);
    const { code, out, err } = await toddler(
      t.signal,
      repo,
      "run",
      "--for",
      "30",
    );
    assert.equal(code, 0, err);
    const summary = logs(repo).find((name) => /^summary-.*\.md$/.test(name));
    assert.ok(summary, "a summary file was written");
    assert.equal(
      out,
      `Stopped: the --for deadline left no room for another stage.\nLanded this run: none\nWaiting on you: none\nNeeds attention: none\nSummary written to ${join(repo, ".sandcastle/logs", summary)}\n`,
    );
    assert.equal(
      existsSync(stateOf(repo)),
      false,
      "the ready issue was not started",
    );
  },
);

// Intent: toddler run always stops its site proxy and exits, even when giving back its machine slots fails; the proxy
// alone would keep the process alive. Here the machine folder's session file is not JSON.
test(
  "toddler run exits when giving back its machine slots fails: exit 1 with the reason, no lock",
  { skip: sandboxSkip },
  async (t) => {
    const repo = project();
    const own = machineAt(join(scratch, "machine-with-unreadable-sessions"));
    writeFileSync(join(own, "sessions.json"), '[{"id":"');
    const { code, out, err } = await inProject(
      t.signal,
      repo,
      { TODDLER_HOME: own },
      [process.execPath, main, "run"],
    );
    assert.equal(code, 1, err);
    assert.equal(
      out,
      "Stopped: no available issues.\nLanded this run: none\nWaiting on you: none\nNeeds attention: none\n",
    );
    assert.match(err, /JSON/);
    assert.equal(existsSync(lockOf(repo)), false);
  },
);

test("--for without a number of minutes above 0 is refused by run and plan, exit 1", async (t) => {
  const repo = project();
  for (const args of [
    ["run", "--for", "0"],
    ["run", "--for", "soon"],
    ["run", "--for"],
    ["plan", "--for", "0"],
  ]) {
    const { code, out, err } = await toddler(t.signal, repo, ...args);
    assert.deepEqual(
      [code, out, err],
      [1, "", "--for needs a number of minutes above 0\n"],
      args.join(" "),
    );
  }
  assert.deepEqual(logs(repo), [], "no run started");
});

test("--loop with an unknown name or no name is refused by run and plan, exit 1", async (t) => {
  const repo = project();
  const valid =
    "valid loops are implement-review, testing, security, refactoring";
  for (const [args, message] of [
    [["run", "--loop", "nope"], `Unknown loop "nope"; ${valid}`],
    [["run", "--loop=nope"], `Unknown loop "nope"; ${valid}`],
    [["run", "--loop"], `--loop needs a name; ${valid}`],
    [["plan", "--loop", "nope"], `Unknown loop "nope"; ${valid}`],
  ] as const) {
    const { code, out, err } = await toddler(t.signal, repo, ...args);
    assert.deepEqual([code, out, err], [1, "", `${message}\n`], args.join(" "));
  }
  assert.deepEqual(logs(repo), [], "no run started");
});
