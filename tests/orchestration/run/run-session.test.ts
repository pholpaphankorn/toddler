import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Quotas } from "../../../src/domain/quota/index.ts";
import {
  config,
  usage,
  fixture,
  issue,
  type Seams,
} from "../../runner-fixture.ts";
import type { Config } from "../../../src/domain/config/index.ts";
import {
  runSession,
  type Proc,
  type SessionOptions,
} from "../../../src/orchestration/run/run-session.ts";
import { RunLog } from "../../../src/orchestration/run/run-log.ts";
import { notifyTerminal } from "../../../src/adapters/terminal/index.ts";
import {
  GitHubForge,
  GitLabForge,
  NoneForge,
} from "../../../src/adapters/forge/index.ts";
import type { Job } from "../../../src/orchestration/runner/index.ts";
import { captureConsole, withConsole } from "../../capture-console.ts";

test("failed lock initialization releases the lock before waiting and allows restart", async () => {
  let calls = 0;
  const h = setup(undefined, undefined, {
    pids: {
      startTime: async () => {
        if (++calls === 1)
          throw Object.assign(new Error("full"), { code: "ENOSPC" });
        return undefined;
      },
    },
  });
  const hooks = {
    waitForLockDisk: async () => {
      assert.equal(existsSync(h.lockPath), false);
      return true;
    },
    recoverDisk: async () => {
      assert.equal(existsSync(h.lockPath), false);
      return true;
    },
  };
  await h.start(hooks);
  await h.start(hooks);
  assert.equal(existsSync(h.lockPath), false);
});

test("a normal session sweeps once before looking up the base", async () => {
  let sweeps = 0;
  const h = setup(async () => {
    assert.equal(sweeps, 1);
    return "main";
  });
  await h.start({
    sweep: async () => {
      sweeps++;
    },
  });
  assert.equal(sweeps, 1);
});

test("startup waits for disk before looking up the base", async () => {
  let free = 0;
  const h = setup(
    async () => {
      assert.ok(free >= 5_000_000_000, "base lookup started with low disk");
      return "main";
    },
    undefined,
    { freeSpace: async () => free },
  );
  const wait = h.clock.wait;
  h.clock.wait = async (ms, signal) => {
    if (ms === 300_000) free = 6_000_000_000;
    await wait(ms, signal);
  };
  await h.start();
  assert.equal(h.state.jobs[1].status, "approved");
});

test("startup retries a disk-full base lookup after space returns", async () => {
  let free = 6_000_000_000;
  let calls = 0;
  const h = setup(
    async () => {
      if (++calls === 1) {
        free = 0;
        throw Object.assign(new Error("no space left on device"), {
          code: "ENOSPC",
        });
      }
      return "main";
    },
    undefined,
    { freeSpace: async () => free },
  );
  const wait = h.clock.wait;
  h.clock.wait = async (ms, signal) => {
    free = 6_000_000_000;
    await wait(ms, signal);
  };
  await h.start();
  assert.equal(calls, 2);
  assert.equal(h.state.jobs[1].status, "approved");
});

// A process stand-in: signals and crashes are emitted on it, exit is recorded.
// The run as the session sees it, with some of its calls replaced; everything else is the real run's, its stop control and hooks included.
type SessionRunner = SessionOptions["runner"];
type SessionCalls = Partial<SessionRunner["workspace"]>;
function sessionRunner(
  runner: SessionRunner,
  calls: SessionCalls,
): SessionRunner {
  return { ...runner, workspace: { ...runner.workspace, ...calls } };
}

function setup(
  baseBranch: () => Promise<string> = async () => "main",
  notify: () => void | Promise<void> = () => {},
  {
    pids = { startTime: async () => undefined }, // no process is alive
    ...seams
  }: Seams & Pick<SessionOptions, "pids"> = {},
  overrides: Partial<Config> = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "toddler-session-"));
  const proc = Object.assign(new EventEmitter(), {
    pid: 4242,
    exitCode: undefined as number | undefined,
    exits: [] as number[],
    exit(code: number) {
      this.exits.push(code);
    },
  });
  const caffeinate = Object.assign(new EventEmitter(), {
    killed: false,
    kill() {
      this.killed = true;
    },
  });
  const spawned: { args: string[] }[] = [];
  const f = fixture(overrides, seams);
  f.tracker.issues = async () => [issue(1)];
  const lockPath = join(dir, "runner.lock");
  const logPath = join(dir, "run.log");
  const start = (calls: SessionCalls = {}) =>
    runSession({
      runner: sessionRunner(f.runner, calls),
      quotas: f.quotas,
      lockPath,
      log: new RunLog(logPath),
      version: "1.2.3",
      providers: ["codex", "claude"],
      baseBranch,
      notify,
      proc: proc as unknown as Proc,
      pids,
      spawn: ((_cmd: string, args: string[]) => {
        spawned.push({ args });
        return caffeinate;
      }) as never,
    });
  return { ...f, proc, caffeinate, spawned, lockPath, logPath, start, dir };
}

test("a run ending and a newly attentive issue each notify once", async () => {
  let notifications = 0;
  const h = setup(
    async () => "main",
    () => {
      notifications++;
    },
    {},
    { maxFailedStages: 1 },
  );
  h.fakeStage.impl = async () => {
    throw new Error("needs help");
  };
  await h.start();
  assert.equal(h.state.jobs[1].attention?.reason, "stage-failed");
  assert.equal(notifications, 2);
});

test("notification diagnostics precede the final run marker", async () => {
  const dir = mkdtempSync(join(tmpdir(), "toddler-delayed-notify-"));
  const device = join(dir, "device"),
    script = join(dir, "osascript");
  writeFileSync(device, "");
  writeFileSync(
    script,
    "#!/bin/sh\nsleep 0.1\nprintf 'refused\\n' >&2\nexit 1\n",
  );
  chmodSync(script, 0o755);
  let h: ReturnType<typeof setup>;
  h = setup(
    async () => "main",
    () =>
      notifyTerminal((line) => new RunLog(h.logPath).line(line), {
        device,
        tty: "/dev/ttys007",
        platform: "darwin",
        terminal: "Apple_Terminal",
        osascript: script,
      }),
  );
  await h.start();
  assert.match(
    readFileSync(h.logPath, "utf8"),
    /terminal notification: refused\n.*run ended: no available issues\n$/,
  );
});

test("startup sweeps after locking even when the base lookup fails", async () => {
  let h: ReturnType<typeof setup>;
  h = setup(
    async () => {
      throw new Error("base unavailable");
    },
    () => new RunLog(h.logPath).line("terminal notification: refused"),
  );
  let swept = false;
  await assert.rejects(
    h.start({
      sweep: async () => {
        assert.ok(existsSync(h.lockPath));
        swept = true;
      },
    }),
    /base unavailable/,
  );
  assert.match(
    readFileSync(h.logPath, "utf8"),
    /terminal notification: refused\n.*run ended: base unavailable\n$/,
  );
  assert.ok(swept);
});

test("a run logs its start line and ends with run ended, holding caffeinate -is -w <pid> only while it runs", async () => {
  const { start, logPath, spawned, caffeinate, lockPath, runner, fakeStage } =
    setup();
  fakeStage.impl = async () => {
    assert.ok(existsSync(lockPath));
    assert.equal(caffeinate.killed, false);
    return { sha: "reviewed", stdout: "done", verification: "" };
  };
  await start();
  assert.deepEqual(spawned[0].args, ["-is", "-w", "4242"]);
  assert.equal(caffeinate.killed, true);
  assert.equal(existsSync(lockPath), false);
  const lines = readFileSync(logPath, "utf8").trimEnd().split("\n");
  assert.match(
    lines[0],
    /toddler 1.2.3 pid 4242 providers codex,claude base main/,
  );
  assert.match(lines.at(-1)!, /run ended: no available issues$/);
});

test("SIGHUP stops the run like the first Ctrl+C: state kept, lock gone", async () => {
  const {
    start,
    proc,
    runner,
    state,
    lockPath,
    logPath,
    caffeinate,
    fakeStage,
  } = setup();
  const impl = fakeStage.impl;
  fakeStage.impl = async (job, provider, role, prompt) => {
    proc.emit("SIGHUP", "SIGHUP");
    return impl(job, provider, role, prompt);
  };
  const outcome = await start();
  assert.deepEqual(outcome.stop, { kind: "interrupted" });
  assert.equal(state.jobs[1].status, "review");
  assert.equal(existsSync(lockPath), false);
  assert.equal(caffeinate.killed, true);
  assert.equal(proc.exits.length, 0);
  assert.equal(proc.exitCode, 130);
  const log = readFileSync(logPath, "utf8");
  assert.match(log, /signal received: SIGHUP/);
  assert.match(log, /stopped: terminal closed/);
  assert.match(log, /run ended: terminal closed\n$/);
});

test("SIGHUP during a quota sleep still logs terminal closed", async () => {
  const { start, proc, logPath, lockPath, clock } = setup(
    undefined,
    undefined,
    { quotas: new Quotas(config, async () => usage(0)) },
  );
  clock.wait = async () => void proc.emit("SIGHUP", "SIGHUP");
  const outcome = await start();
  assert.deepEqual(outcome.stop, { kind: "interrupted-while-sleeping" });
  assert.equal(existsSync(lockPath), false);
  const log = readFileSync(logPath, "utf8");
  assert.match(log, /stopped: terminal closed/);
  assert.match(log, /run ended: terminal closed\n$/);
});

test("a second Ctrl+C logs a forced end before exiting 130", async () => {
  let notifications = 0;
  const h = setup(
    async () => "main",
    () => {
      notifications++;
    },
  );
  const { start, proc, runner, logPath, fakeStage } = h;
  fakeStage.impl = async () => {
    proc.emit("SIGINT", "SIGINT");
    proc.emit("SIGINT", "SIGINT");
    return { sha: "reviewed", stdout: "done", verification: "" };
  };
  await start();
  assert.equal(notifications, 1);
  assert.ok(proc.exits.length && proc.exits.every((c) => c === 130));
  assert.match(
    readFileSync(logPath, "utf8"),
    /run ended: interrupted \(forced\)/,
  );
});

test("a second Ctrl+C exits while terminal automation is waiting", async () => {
  const dir = mkdtempSync(join(tmpdir(), "toddler-notify-interrupt-"));
  const device = join(dir, "device"),
    script = join(dir, "osascript"),
    started = join(dir, "started"),
    release = join(dir, "release");
  writeFileSync(device, "");
  writeFileSync(
    script,
    `#!/bin/sh\ntouch '${started}'\nwhile [ ! -f '${release}' ]; do sleep 0.1; done\n`,
  );
  chmodSync(script, 0o755);
  const h = setup(
    async () => "main",
    () =>
      notifyTerminal(() => {}, {
        device,
        tty: "/dev/ttys007",
        platform: "darwin",
        terminal: "Apple_Terminal",
        osascript: script,
      }),
  );
  let exitsBeforeRelease: number[] = [];
  h.fakeStage.impl = async () => {
    h.runner.issues.onAttention!();
    for (let i = 0; i < 100 && !existsSync(started); i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(existsSync(started));
    h.proc.emit("SIGINT", "SIGINT");
    h.proc.emit("SIGINT", "SIGINT");
    assert.equal(existsSync(release), false);
    await new Promise((resolve) => setTimeout(resolve, 800));
    exitsBeforeRelease = h.proc.exits.slice();
    writeFileSync(release, "");
    return { sha: "reviewed", stdout: "done", verification: "" };
  };
  await h.start();
  assert.deepEqual(exitsBeforeRelease, [130]);
});

test("Ctrl+C forces exit while crash notification is blocked", async () => {
  let release!: () => void;
  const notification = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = setup(
    async () => "main",
    () => notification,
  );
  let exits: number[] = [];
  h.fakeStage.impl = async () => {
    const quiet = captureConsole("error");
    h.proc.emit("uncaughtException", new Error("boom"));
    quiet.restore();
    h.proc.emit("SIGINT", "SIGINT");
    h.proc.emit("SIGINT", "SIGINT");
    await new Promise((resolve) => setTimeout(resolve, 800));
    exits = h.proc.exits.slice();
    release();
    return { sha: "reviewed", stdout: "done", verification: "" };
  };
  await h.start();
  assert.deepEqual(exits, [130]);
});

test("a crash during push prevents request creation while notification waits", async () => {
  let releaseNotification!: () => void;
  let releasePush!: () => void;
  let pushStarted!: () => void;
  const notification = new Promise<void>((resolve) => {
    releaseNotification = resolve;
  });
  const pushing = new Promise<void>((resolve) => {
    pushStarted = resolve;
  });
  const blockedPush = new Promise<void>((resolve) => {
    releasePush = resolve;
  });
  const h = setup(
    async () => "main",
    () => notification,
  );
  const calls: string[] = [];
  const forge = new GitHubForge(
    h.dir,
    { ...config, landing: "request" },
    async () => {
      pushStarted();
      await blockedPush;
      return "";
    },
    async (_, args = []) => {
      calls.push(args.join(" "));
      return "[]";
    },
  );
  h.forge.deliver = (input) => forge.deliver(input);
  const running = h.start();
  try {
    await pushing;
    const quiet = captureConsole("error");
    h.proc.emit("uncaughtException", new Error("boom"));
    quiet.restore();
    releasePush();
    for (let i = 0; i < 10; i++)
      await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, []);
    assert.deepEqual(h.proc.exits, []);
  } finally {
    releasePush();
    releaseNotification();
    await running;
  }
});

for (const mode of ["crash", "forced"] as const) {
  for (const target of ["request", "local", "checked-out"] as const) {
    test(`${mode} prevents ${target} write while notification waits`, async () => {
      let releaseNotification!: () => void;
      let releaseOperation!: () => void;
      let started!: () => void;
      const notification = new Promise<void>((resolve) => {
        releaseNotification = resolve;
      });
      const blocked = new Promise<void>((resolve) => {
        releaseOperation = resolve;
      });
      const startedOperation = new Promise<void>((resolve) => {
        started = resolve;
      });
      const h = setup(
        async () => "main",
        () => notification,
      );
      const calls: string[] = [];
      let branchChecks = 0;
      const forge =
        target === "request"
          ? new GitHubForge(
              h.dir,
              { ...config, landing: "request" },
              async () => "",
              async (_, args = []) => {
                calls.push(args.join(" "));
                if (args[1] === "list") return "[]";
                if (args[1] === "create") {
                  started();
                  await blocked;
                  return "created";
                }
                return JSON.stringify({
                  allow_merge_commit: true,
                  viewerDefaultMergeMethod: "MERGE",
                });
              },
            )
          : new NoneForge(h.dir, async (_, args = []) => {
              calls.push(args.join(" "));
              if (args[0] === "rev-parse") return "base";
              if (args[0] === "merge-base") return "";
              if (args[0] === "branch") {
                if (target === "local" || ++branchChecks === 2) {
                  started();
                  await blocked;
                }
                return target === "local" ? "other" : "main";
              }
              return "";
            });
      h.forge.deliver = (input) => forge.deliver(input);
      const running = h.start();
      try {
        await startedOperation;
        if (mode === "crash") {
          const quiet = captureConsole("error");
          h.proc.emit("uncaughtException", new Error("boom"));
          quiet.restore();
        } else {
          h.proc.emit("SIGINT", "SIGINT");
          h.proc.emit("SIGINT", "SIGINT");
        }
        releaseOperation();
        for (let i = 0; i < 10; i++)
          await new Promise((resolve) => setImmediate(resolve));
        assert.equal(
          calls.some(
            (call) =>
              call.includes("pr merge") ||
              call.startsWith("update-ref") ||
              call.startsWith("merge --ff-only"),
          ),
          false,
        );
        assert.equal(h.state.jobs[1]?.attention, undefined);
        assert.deepEqual(h.proc.exits, []);
      } finally {
        releaseOperation();
        releaseNotification();
        await running;
      }
    });
  }
}

test("GitLab push interrupted gracefully restores auto-merge before restart", async () => {
  let release!: () => void;
  let started!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pushing = new Promise<void>((resolve) => {
    started = resolve;
  });
  let autoMerge = true;
  const mr = {
    iid: 1,
    state: "opened",
    web_url: "https://gitlab.example/p/merge_requests/1",
    sha: "reviewed",
    detailed_merge_status: "mergeable",
  };
  const forge = new GitLabForge(
    "/repo",
    { ...config, landing: "request" },
    async () => {
      autoMerge = false;
      started();
      await blocked;
      return "";
    },
    async (_, args = []) => {
      if (args.includes("--method")) {
        autoMerge = true;
        return "{}";
      }
      if (args.includes("--paginate")) return JSON.stringify(mr);
      return JSON.stringify({ ...mr, merge_when_pipeline_succeeds: autoMerge });
    },
  );
  const h = setup();
  h.forge.deliver = (input) => forge.deliver(input);
  const running = h.start();
  try {
    await pushing;
    h.proc.emit("SIGINT", "SIGINT");
    release();
    await running;
    assert.equal(autoMerge, true);
    assert.equal(
      (await forge.poll({ branch: "branch", sha: "reviewed", base: "main" }))
        .state,
      "waiting",
    );
  } finally {
    release();
  }
});

test("a crash prevents an in-flight review from starting landing while notification waits", async () => {
  let release!: () => void;
  const notification = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = setup(
    async () => "main",
    () => notification,
  );
  const original = h.fakeStage.impl;
  h.fakeStage.impl = async (job, provider, role, prompt) => {
    if (role === "review") {
      const quiet = captureConsole("error");
      h.proc.emit("uncaughtException", new Error("boom"));
      quiet.restore();
    }
    return original(job, provider, role, prompt);
  };
  const running = h.start();
  try {
    const deadline = Date.now() + 10_000;
    while (h.state.jobs[1]?.status !== "approved" && Date.now() < deadline)
      await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.state.jobs[1]?.status, "approved");
    assert.equal(
      h.events.some(([event]) => event === "open"),
      false,
    );
  } finally {
    release();
    await running;
  }
});

test("a crash leaves an in-flight manual-merge recheck unchanged", async () => {
  let releaseNotification!: () => void;
  let releasePoll!: () => void;
  let pollStarted!: () => void;
  const notification = new Promise<void>((resolve) => {
    releaseNotification = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    releasePoll = resolve;
  });
  const polling = new Promise<void>((resolve) => {
    pollStarted = resolve;
  });
  const h = setup(
    async () => "main",
    () => notification,
  );
  h.state.jobs[1] = {
    number: 1,
    status: "approved",
    pr: "pr",
    branch: "branch",
    baseBranch: "main",
    reviewedSha: "reviewed",
    attention: { reason: "refused", detail: "needs attention" },
  } as Job;
  h.forge.poll = async () => {
    pollStarted();
    await blocked;
    return { state: "landed" };
  };
  const running = h.start();
  try {
    await polling;
    const quiet = captureConsole("error");
    h.proc.emit("uncaughtException", new Error("boom"));
    quiet.restore();
    releasePoll();
    for (let i = 0; i < 10; i++)
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.state.jobs[1].status, "approved");
    assert.ok(h.state.jobs[1].attention);
  } finally {
    releasePoll();
    releaseNotification();
    await running;
  }
});

for (const event of ["uncaughtException", "unhandledRejection"])
  test(`${event} ends the run as crashed: toddler bug with exit 1, a stack and no lock`, async () => {
    let h: ReturnType<typeof setup>;
    h = setup(
      async () => "main",
      () => new RunLog(h.logPath).line("terminal notification: refused"),
    );
    const { start, proc, runner, lockPath, logPath, caffeinate, fakeStage } = h;
    const seen: unknown[] = [];
    const impl = fakeStage.impl;
    fakeStage.impl = async (job, provider, role, prompt) => {
      const quiet = captureConsole("error");
      proc.emit(event, new Error("boom"));
      quiet.restore();
      for (let i = 0; i < 100 && !proc.exits.length; i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(proc.exits.length, "crash did not exit within one second");
      seen.push(
        proc.exits.slice(),
        existsSync(lockPath),
        caffeinate.killed,
        readFileSync(logPath, "utf8"),
      );
      return impl(job, provider, role, prompt);
    };
    await start();
    const [exits, locked, killed, log] = seen;
    assert.deepEqual(exits, [1]);
    assert.equal(locked, false);
    assert.equal(killed, true);
    assert.match(log as string, /crash: Error: boom\n\s+at /);
    assert.match(log as string, /run ended: crashed: toddler bug\n$/);
    assert.match(
      log as string,
      /terminal notification: refused\n.*run ended: crashed: toddler bug\n$/,
    );
  });

for (const mode of ["interrupt", "crash"]) {
  test(`real ${mode} exit rings and records the end`, () => {
    const dir = mkdtempSync(join(tmpdir(), "toddler-exit-"));
    const device = join(dir, "device");
    const log = join(dir, "run.log");
    writeFileSync(device, "");
    writeFileSync(join(dir, "ps"), "#!/bin/sh\nprintf 'ttys007\\n'\n");
    writeFileSync(
      join(dir, "osascript"),
      "#!/bin/sh\nsleep 0.1\nprintf 'refused (-1743)\\n' >&2\nexit 1\n",
    );
    chmodSync(join(dir, "ps"), 0o755);
    chmodSync(join(dir, "osascript"), 0o755);
    const script = join(dir, "child.mjs");
    writeFileSync(
      script,
      `
      import { runSession } from ${JSON.stringify(pathToFileURL(join(process.cwd(), "src/orchestration/run/run-session.ts")).href)};
      import { RunLog } from ${JSON.stringify(pathToFileURL(join(process.cwd(), "src/orchestration/run/run-log.ts")).href)};
      import { notifyTerminal } from ${JSON.stringify(pathToFileURL(join(process.cwd(), "src/adapters/terminal/index.ts")).href)};
      const log = new RunLog(${JSON.stringify(log)});
      const runner = {
        issues: {}, control: { stop() {}, forceStop() {} },
        workspace: { sweep: async () => {}, retry: async f => f(), ready: async () => true },
        run: async () => { setTimeout(() => { ${mode === "interrupt" ? 'process.emit("SIGINT", "SIGINT"); process.emit("SIGINT", "SIGINT");' : 'throw new Error("boom");'} }, 10); await new Promise(() => {}); }
      };
      await runSession({ runner, pids: { startTime: async () => undefined }, quotas: { stop() {} }, lockPath: ${JSON.stringify(join(dir, "lock"))}, log, version: "test", providers: [], baseBranch: async () => "main", notify: () => notifyTerminal(m => log.line(m), { device: ${JSON.stringify(device)}, platform: "darwin", terminal: "Apple_Terminal" }) });
    `,
    );
    const result = spawnSync(process.execPath, [script], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      encoding: "utf8",
      timeout: 15000,
    });
    assert.equal(result.status, mode === "interrupt" ? 130 : 1, result.stderr);
    assert.equal(readFileSync(device, "utf8"), "\x07");
    assert.match(
      readFileSync(log, "utf8"),
      mode === "interrupt"
        ? /terminal notification: (?:refused \(-1743\)|timed out during forced shutdown)\n.*run ended: /
        : /terminal notification: refused \(-1743\)\n.*run ended: /,
    );
    assert.match(readFileSync(log, "utf8"), /run ended: .*\n$/);
  });
}

// Intent (issue 188): a second Ctrl+C that outlasts its half-second wait kills the osascript still running rather
// than leaving it behind.
test("forced interrupt kills the pending terminal automation subprocess", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "toddler-kill-notify-"));
  const device = join(dir, "device"),
    held = join(dir, "held"),
    started = join(dir, "started"),
    script = join(dir, "osascript"),
    child = join(dir, "child.mjs");
  writeFileSync(device, "");
  // Each fake osascript holds this pipe's write end until it exits, so the read below ends only once every one has
  // exited, whoever collects it afterwards. The process table cannot tell this in time: a killed process stays listed
  // after toddler exits, until the system's init process collects it.
  execFileSync("mkfifo", [held]);
  // The sleep outlasts the 60-second limit `npm test` gives each test, so a fake can exit within the test only if
  // something kills it.
  writeFileSync(
    script,
    `#!/bin/sh\n: > '${started}'\nexec sleep 90 3>'${held}'\n`,
  );
  chmodSync(script, 0o755);
  const reader = createReadStream(held).resume();
  // The test's own write end keeps the read from ending before the first fake opens the pipe. Each open waits for the
  // other end, so both run off the main thread.
  const writer = await open(held, "w");
  let ended = false;
  const allExited = once(reader, "end").then(() => (ended = true));
  writeFileSync(
    child,
    `
    import { existsSync } from 'node:fs';
    import { runSession } from ${JSON.stringify(pathToFileURL(join(process.cwd(), "src/orchestration/run/run-session.ts")).href)};
    import { RunLog } from ${JSON.stringify(pathToFileURL(join(process.cwd(), "src/orchestration/run/run-log.ts")).href)};
    import { notifyTerminal } from ${JSON.stringify(pathToFileURL(join(process.cwd(), "src/adapters/terminal/index.ts")).href)};
    const log = new RunLog(${JSON.stringify(join(dir, "run.log"))});
    const runner = { issues: {}, control: { stop() {}, forceStop() {} }, workspace: { sweep: async () => {}, retry: async f => f(), ready: async () => true }, run: async () => { runner.issues.onAttention(); const timer = setInterval(() => { if (existsSync(${JSON.stringify(started)})) { clearInterval(timer); process.emit('SIGINT', 'SIGINT'); process.emit('SIGINT', 'SIGINT'); } }, 10); await new Promise(() => {}); } };
    await runSession({ runner, pids: { startTime: async () => undefined }, quotas: { stop() {} }, lockPath: ${JSON.stringify(join(dir, "lock"))}, log, version: 'test', providers: [], baseBranch: async () => 'main', notify: signal => notifyTerminal(m => log.line(m), { signal, device: ${JSON.stringify(device)}, tty: '/dev/ttys007', platform: 'darwin', terminal: 'Apple_Terminal', osascript: ${JSON.stringify(script)} }) });
  `,
  );
  // Its own process group, which the fakes join, so a failed run can still kill a fake it left behind.
  const session = spawn(process.execPath, [child], {
    detached: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  t.after(async () => {
    await writer.close();
    if (!ended)
      try {
        process.kill(-session.pid!, "SIGKILL");
      } catch (error) {
        // ESRCH: every process in the group has already gone.
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    reader.destroy();
  });
  let stderr = "";
  session.stderr.on("data", (chunk) => (stderr += chunk));
  const [status] = await once(session, "close");
  await writer.close();
  assert.equal(status, 130, stderr);
  assert.match(
    readFileSync(join(dir, "run.log"), "utf8"),
    /terminal notification:.*timed out/,
  );
  await allExited;
  assert.equal(readFileSync(device, "utf8"), "\x07");
});

// A pid table in which run 999 started at `start` and no other pid is alive.
const pidsWith999 = (start: string | undefined) => ({
  startTime: async (pid: number) => (pid === 999 ? start : undefined),
});
const writeLock = (path: string) =>
  writeFileSync(path, "999\nMon Jan 1 00:00:00 2026\n");

test("a live pid with the same start time refuses the run", async () => {
  const s = setup(undefined, undefined, {
    pids: pidsWith999("Mon Jan 1 00:00:00 2026"),
  });
  writeLock(s.lockPath);
  await assert.rejects(s.start(), /lock held by run 999/);
  assert.ok(existsSync(s.lockPath));
});

// Intent: where `ps` cannot start, a running pid reads as "" (no start time), and a live run's lock still refuses.
test("a live pid whose start time cannot be read refuses the run", async () => {
  const s = setup(undefined, undefined, { pids: pidsWith999("") });
  writeLock(s.lockPath);
  await assert.rejects(s.start(), /lock held by run 999/);
  assert.ok(existsSync(s.lockPath));
});

test("a dead pid lock is cleared and logged", async () => {
  const s = setup(undefined, undefined, { pids: pidsWith999(undefined) });
  writeLock(s.lockPath);
  await s.start();
  assert.match(
    readFileSync(s.logPath, "utf8"),
    /cleared stale lock left by run 999\n/,
  );
});

test("a reused pid (different start time) is cleared", async () => {
  const s = setup(undefined, undefined, {
    pids: pidsWith999("Tue Feb 2 00:00:00 2026"),
  });
  writeLock(s.lockPath);
  await s.start();
  assert.match(
    readFileSync(s.logPath, "utf8"),
    /cleared stale lock left by run 999\n/,
  );
});

test("a previous log with no run ended line is reported; a finished one is not", async () => {
  const s = setup();
  writeFileSync(
    join(s.dir, "run-2020-01-01.log"),
    "t toddler 1 pid 77 providers x base main\nt working on #3\n",
  );
  const { lines: out } = await withConsole("log", () => s.start());
  const expected =
    /previous run 77 ended without a final line.*last line: t working on #3/;
  assert.match(readFileSync(s.logPath, "utf8"), expected);
  assert.ok(out.some((l) => expected.test(l)));

  const t = setup();
  writeFileSync(
    join(t.dir, "run-2020-01-01.log"),
    "t pid 77 x\nt run ended: no available issues\n",
  );
  await t.start();
  assert.doesNotMatch(readFileSync(t.logPath, "utf8"), /previous run/);
});
