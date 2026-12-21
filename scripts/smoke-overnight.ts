// By hand, on a Mac (Seatbelt): the real CLI, real git and real sandboxes against a scripted,
// misbehaving fake agent and a flaky local origin. No model calls, no real logins, no network
// beyond 127.0.0.1. Everything lives in a temp dir; phol's HOME, Keychain and repositories are not touched.
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import "../src/adapters/providers/index.ts"; // first: it breaks an import cycle through the Claude adapter
import { claudeCredentials } from "../src/adapters/providers/claude/index.ts";

const run = promisify(execFile);
const checkout = fileURLToPath(new URL("..", import.meta.url));
const started = Date.now();
const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "PASS" : "FAIL"}: ${name}${!ok && detail ? ` (${detail})` : ""}`,
  );
  if (!ok) failures.push(name);
};
const until = async (what: string, ms: number, done: () => boolean) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200))
    if (done()) return true;
  console.log(`timed out waiting for ${what}`);
  return false;
};

const root = realpathSync(
  mkdtempSync(join(tmpdir(), "toddler-overnight-smoke-")),
);
const bin = join(root, "bin");
const state = join(root, "state");
const home = join(root, "home");
const claudeDir = join(root, "claude-config");
const codexDir = join(root, "codex-home");
const origin = join(root, "origin.git");
const repo = join(root, "repo");
for (const dir of [bin, state, home, claudeDir, codexDir]) mkdirSync(dir);
// macOS's own git, not the first one on PATH: the sandbox reads only system folders and PATH
// folders, and a git that is itself a wrapper (an app's or a version manager's) can need a binary
// outside them. Such a wrapper then searches PATH, finds the smoke's wrapper below, and gives up
// with "git: not found" (exit 127).
const realGit = "/usr/bin/git";
const git = async (cwd: string, ...args: string[]) =>
  (await run(realGit, args, { cwd })).stdout.trim();

// Event and first-call server: the sandbox cannot write to the temp dir, but it can reach 127.0.0.1.
const events: string[] = [];
const seen = new Set<string>();
// Misbehaviour is armed only for the final run, so the runs the script kills cannot use it up.
let armed = false;
const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/first") {
    const key = url.searchParams.get("key") ?? "";
    const isFirst = armed && !seen.has(key);
    response.end(isFirst ? "1" : "0");
    if (isFirst) seen.add(key);
  } else {
    events.push(url.searchParams.get("name") ?? "");
    response.end("ok");
  }
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as { port: number }).port;

// The fake agent, installed as both `claude` and `codex`, plus fake usage and verify commands.
copyFileSync(
  join(checkout, "scripts/smoke-fake-agent.mjs"),
  join(bin, "smoke-fake-agent.mjs"),
);
writeFileSync(join(bin, "config.json"), JSON.stringify({ port }));
mkdirSync(join(bin, "fixtures"));
const fixtures = join(checkout, "tests/fixtures/smoke");
for (const name of readdirSync(fixtures))
  copyFileSync(join(fixtures, name), join(bin, "fixtures", name));
const tool = (name: string, body: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};
const fake = `"${process.execPath}" "${join(bin, "smoke-fake-agent.mjs")}"`;
tool("claude", `exec ${fake} claude "$@"`);
tool("codex", `exec ${fake} codex "$@"`);
tool("smoke-verify", `exec ${fake} verify "$@"`);
tool("claude-usage", `exec ${fake} usage claude`);
tool("codex-usage", `exec ${fake} usage codex`);
// The first fetch and the first push of each caller fail; the sandbox cannot write the marker, so it never sees a failure.
tool(
  "git",
  `sub=; skip=0
for a; do
  if [ $skip = 1 ]; then skip=0; continue; fi
  case $a in -C|-c) skip=1;; -*) ;; *) sub=$a; break;; esac
done
case $sub in
  fetch|push)
    if mkdir "${state}/failed-\${SMOKE_WHO:-toddler}-$sub" 2>/dev/null; then
      echo "fatal: unable to access the origin (smoke: the first $sub fails)" >&2
      exit 128
    fi;;
esac
exec ${realGit} "$@"`,
);

// Logins in the temp config dirs, never phol's own.
writeFileSync(
  join(claudeDir, ".credentials.json"),
  JSON.stringify({
    claudeAiOauth: {
      accessToken: "smoke-claude-token",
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

// A bare origin and a clone with a committed config and one open issue per misbehaviour.
const markers = [
  "do-work",
  "forget-commit",
  "exit-1",
  "limit-line",
  "login-401",
];
const issueFiles = markers.map(
  (marker, i) => `.sandcastle/specs/1-smoke/issues/${i + 1}-${marker}.md`,
);
await git(root, "init", "--bare", "-b", "main", origin);
await git(root, "init", "-b", "main", repo);
await git(repo, "config", "user.name", "Smoke");
await git(repo, "config", "user.email", "smoke@example.invalid");
mkdirSync(join(repo, ".sandcastle/specs/1-smoke/issues"), { recursive: true });
writeFileSync(
  join(repo, ".sandcastle/config.json"),
  JSON.stringify(
    {
      forge: "none",
      issues: "files",
      verify: "smoke-verify",
      commandTimeoutMinutes: 1,
      maxParallelIssues: 3,
      roles: { implementation: { skills: [] }, review: { skills: [] } },
    },
    null,
    2,
  ),
);
writeFileSync(
  join(repo, ".sandcastle/.gitignore"),
  ".env\nlogs/\nworktrees/\nstate.json\nstate.json.tmp\nrunner.lock\n",
);
writeFileSync(
  join(repo, ".sandcastle/specs/1-smoke/spec.md"),
  "---\ntitle: Smoke\nlabels: []\nstatus: open\n---\n# Smoke\n",
);
markers.forEach((marker, i) =>
  writeFileSync(
    join(repo, issueFiles[i]),
    `---\ntitle: Smoke ${marker}\nlabels: [toddler, parallel-safe]\nblocked_by: []\nparent: 1\nstatus: open\n---\n## What to build\n\nSMOKE-ISSUE-${i + 1}\n\nMARKER: ${marker}\n\n## Acceptance criteria\n\n- [ ] smoke-${i + 1}.txt is committed on main\n`,
  ),
);
writeFileSync(join(repo, "README.md"), "smoke repository\n");
await git(repo, "add", "-A");
await git(repo, "commit", "-m", "Smoke fixture");
await git(repo, "remote", "add", "origin", origin);
const flaky = async (...args: string[]) => {
  // The first fetch and the first push fail through the wrapper; one retry succeeds.
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    SMOKE_WHO: "script",
  };
  const once = () =>
    run("git", args, { cwd: repo, env }).then(
      () => true,
      () => false,
    );
  const firstOk = await once();
  return { firstFailed: !firstOk, thenOk: firstOk || (await once()) };
};
for (const [verb, args] of [
  ["push", ["push", "origin", "main"]],
  ["fetch", ["fetch", "origin"]],
] as const) {
  const r = await flaky(...args);
  check(
    `the flaky origin fails the first ${verb}, then accepts the retry`,
    r.firstFailed && r.thenOk,
  );
}
// phol-style uncommitted files, which landing must leave alone.
writeFileSync(
  join(repo, "README.md"),
  "smoke repository\nphol's uncommitted edit\n",
);
writeFileSync(join(repo, "notes.txt"), "phol's untracked notes\n");
const pholStatus = await git(repo, "status", "--porcelain");
const pholFiles = ["README.md", "notes.txt"].map((f) =>
  readFileSync(join(repo, f), "utf8"),
);

// The real CLI, with the temp logins and fake tools in front of everything else.
const env = {
  ...process.env,
  PATH: `${bin}:${process.env.PATH}`,
  HOME: home,
  CLAUDE_CONFIG_DIR: claudeDir,
  CODEX_HOME: codexDir,
  CLAUDE_USAGE_COMMAND: join(bin, "claude-usage"),
  CODEX_USAGE_COMMAND: join(bin, "codex-usage"),
};
check(
  "the Keychain is not read when CLAUDE_CONFIG_DIR is set",
  await (async () => {
    const saved = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = claudeDir;
    let reads = 0;
    try {
      const found = await claudeCredentials(async () => {
        reads++;
        return "{}";
      });
      // Also with the real Keychain reader: a phol login there must not win over the temp one.
      const real = await claudeCredentials();
      return (
        reads === 0 &&
        found?.accessToken === "smoke-claude-token" &&
        real?.accessToken === "smoke-claude-token"
      );
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = saved;
    }
  })(),
);

interface Toddler {
  child: ChildProcess;
  pid: number;
  out: string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}
const toddlers: ChildProcess[] = [];
const output = (name: string) => {
  const path = join(root, `${name}.out`);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};
function start(name: string): Toddler {
  const child = spawn(
    process.execPath,
    [join(checkout, "src/main.ts"), "run"],
    { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  toddlers.push(child);
  let text = "";
  const t: Toddler = {
    child,
    pid: child.pid!,
    get out() {
      return text;
    },
    exited: new Promise((resolve) =>
      child.on("exit", (code, signal) => resolve({ code, signal })),
    ),
  };
  for (const stream of [child.stdout!, child.stderr!])
    stream.on("data", (chunk) => {
      text += chunk;
      writeFileSync(join(root, `${name}.out`), text);
    });
  return t;
}
async function caffeinating(pid: number): Promise<boolean> {
  const { stdout } = await run("/bin/ps", ["-axo", "command="]);
  return stdout
    .split("\n")
    .some((line) => line.includes("caffeinate") && line.includes(`-w ${pid}`));
}
const agentCalls = () => events.filter((e) => e.startsWith("agent ")).length;
const runLogs = () =>
  existsSync(join(repo, ".sandcastle/logs"))
    ? readdirSync(join(repo, ".sandcastle/logs"))
        .filter((f) => f.startsWith("run-"))
        .sort()
    : [];
const lastRunLog = () => {
  const logs = runLogs();
  return logs.length
    ? readFileSync(join(repo, ".sandcastle/logs", logs.at(-1)!), "utf8")
    : "";
};
const lock = join(repo, ".sandcastle/runner.lock");

try {
  // 1. kill -9 mid-run: caffeinate must follow it down, and the next run must report the silent death.
  const a = start("run-1-kill9");
  check(
    "a run starts an agent",
    await until("the first agent call", 120_000, () => agentCalls() > 0),
  );
  check(
    "caffeinate holds the Mac awake while it runs",
    await caffeinating(a.pid),
  );
  a.child.kill("SIGKILL");
  await a.exited;
  // caffeinate -w follows toddler down on its own, a moment later.
  let gone = false;
  for (
    const end = Date.now() + 15_000;
    !gone && Date.now() < end;
    await sleep(500)
  )
    gone = !(await caffeinating(a.pid));
  check("no caffeinate is left after kill -9", gone);
  check(
    "kill -9 leaves a log with no final line",
    !/run ended: /.test(lastRunLog()),
  );

  // 2. Rerun after kill -9, then close its "terminal" (SIGHUP) once an agent works.
  const callsBefore = agentCalls();
  const b = start("run-2-hup");
  check(
    "the rerun reports the dead run and carries on",
    (await until(
      "the rerun's agent",
      120_000,
      () => agentCalls() > callsBefore,
    )) && b.out.includes(`previous run ${a.pid} ended without a final line`),
  );
  b.child.kill("SIGHUP");
  const hup = await b.exited;
  check(
    "SIGHUP stops the run like Ctrl+C (exit 130)",
    hup.code === 130,
    `exit ${hup.code} ${hup.signal ?? ""}`,
  );
  check(
    "SIGHUP is logged as 'terminal closed'",
    /run ended: terminal closed/.test(lastRunLog()),
  );
  check("SIGHUP removes the lock", !existsSync(lock));
  check("no caffeinate is left after SIGHUP", !(await caffeinating(b.pid)));

  // 3. The rest of the night: the misbehaving agents, the hung verify, and every issue landing.
  armed = true;
  const c = start("run-3-finish");
  const finished = await Promise.race([
    c.exited,
    // Unreferenced, so a finished smoke exits at once instead of waiting out the four minutes.
    sleep(240_000, undefined, { ref: false }).then(() => undefined),
  ]);
  if (!finished) {
    c.child.kill("SIGINT");
    await c.exited;
  }
  check(
    "the run exits 0",
    finished?.code === 0,
    finished ? `exit ${finished.code}` : "timed out after 4 minutes",
  );
  check("no caffeinate is left after the run", !(await caffeinating(c.pid)));
  check("a run log exists and ends", /run ended: /.test(lastRunLog()));

  const hung = events.find((e) => e.startsWith("verify hang "));
  const hungPid = Number(hung?.split(" ")[2]);
  check(
    "a hung verify is killed",
    !!hung &&
      (() => {
        try {
          process.kill(hungPid, 0);
          return false;
        } catch {
          return true;
        }
      })() &&
      events.includes("verify pass"),
    hung ? `pid ${hungPid}` : "verify never hung",
  );

  const allClosed = (
    await Promise.all(
      issueFiles.map(async (file) =>
        /^status: closed$/m.test(await git(repo, "show", `main:${file}`)),
      ),
    )
  ).every(Boolean);
  check("every issue is closed", allClosed);
  const notActed = markers
    .filter((m) => m !== "do-work")
    .filter(
      (m) =>
        !events.some((e) => e.startsWith("misbehave ") && e.endsWith(` ${m}`)),
    );
  check(
    "every misbehaviour happened during the final run",
    !notActed.length,
    notActed.join(", "),
  );

  // Origin gets the result through the flaky wrapper (forge: none never pushes by itself).
  check(
    "main is pushed to the flaky origin",
    (await flaky("push", "origin", "main")).thenOk,
  );
  const local = await git(repo, "rev-parse", "main");
  check(
    "origin's main is the local main",
    (await git(origin, "rev-parse", "main")) === local,
  );
  const missing = (
    await Promise.all(
      markers.map((_, i) =>
        git(origin, "cat-file", "-e", `main:smoke-${i + 1}.txt`).then(
          () => "",
          () => `smoke-${i + 1}.txt`,
        ),
      ),
    )
  ).filter(Boolean);
  check(
    "origin's main has each issue's commit",
    !missing.length,
    missing.join(", "),
  );

  const worktrees = (await git(repo, "worktree", "list", "--porcelain"))
    .split("\n")
    .filter((l) => l.startsWith("worktree "));
  check("no worktrees are left", worktrees.length === 1, worktrees.join(" "));
  check(
    "no toddler/* branches are left",
    !(await git(repo, "branch", "--list", "toddler/*")),
    await git(repo, "branch", "--list", "toddler/*"),
  );
  check(
    "no toddler/* branches are left on origin",
    !(await git(origin, "branch", "--list", "toddler/*")),
  );
  check(
    "phol's uncommitted files are untouched",
    (await git(repo, "status", "--porcelain")) === pholStatus &&
      ["README.md", "notes.txt"].every(
        (f, i) => readFileSync(join(repo, f), "utf8") === pholFiles[i],
      ),
  );
} finally {
  for (const child of toddlers)
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  server.close();
  if (failures.length)
    console.log(
      `Kept ${root} for inspection (logs in ${join(repo, ".sandcastle/logs")}, run output in ${root}/*.out).`,
    );
  else rmSync(root, { recursive: true, force: true });
}
const seconds = Math.round((Date.now() - started) / 1000);
if (failures.length) {
  console.log(`FAILED after ${seconds}s: ${failures.join("; ")}`);
  process.exit(1);
}
console.log(`PASS: overnight smoke run in ${seconds}s.`);
