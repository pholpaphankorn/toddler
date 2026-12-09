import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Quotas } from "../src/quota.ts";
import { config, usage, fixture, issue, stub } from "./runner-fixture.ts";
import { RunLog, runSession, type Proc } from "../src/session.ts";

// A process stand-in: signals and crashes are emitted on it, exit is recorded.
function setup() {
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
  const f = fixture();
  f.runner.tracker.issues = async () => [issue(1)];
  const lockPath = join(dir, "runner.lock");
  const logPath = join(dir, "run.log");
  const start = () =>
    runSession({
      runner: f.runner,
      quotas: f.quotas,
      lockPath,
      log: new RunLog(logPath),
      version: "1.2.3",
      providers: ["codex", "claude"],
      baseBranch: async () => "main",
      proc: proc as unknown as Proc,
      spawn: ((_cmd: string, args: string[]) => {
        spawned.push({ args });
        return caffeinate;
      }) as never,
    });
  return { ...f, proc, caffeinate, spawned, lockPath, logPath, start, dir };
}

test("a run logs its start line and ends with run ended, holding caffeinate -is -w <pid> only while it runs", async () => {
  const { start, logPath, spawned, caffeinate, lockPath, runner } = setup();
  stub(runner).impl = async () => {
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
  const { start, proc, runner, state, lockPath, logPath, caffeinate } = setup();
  const impl = stub(runner).impl;
  stub(runner).impl = async (job, provider, role, prompt) => {
    proc.emit("SIGHUP", "SIGHUP");
    return impl(job, provider, role, prompt);
  };
  const outcome = await start();
  assert.deepEqual(outcome.stop, { kind: "interrupted" });
  assert.equal(state.jobs[1].status, "approved");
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
  const { start, proc, runner, logPath, lockPath } = setup();
  runner.scheduler.quotas = new Quotas(config, async () => usage(0));
  runner.scheduler.clock = {
    now: () => Date.now(),
    wait: async () => void proc.emit("SIGHUP", "SIGHUP"),
  };
  const outcome = await start();
  assert.deepEqual(outcome.stop, { kind: "interrupted-while-sleeping" });
  assert.equal(existsSync(lockPath), false);
  const log = readFileSync(logPath, "utf8");
  assert.match(log, /stopped: terminal closed/);
  assert.match(log, /run ended: terminal closed\n$/);
});

test("a second Ctrl+C logs a forced end before exiting 130", async () => {
  const { start, proc, runner, logPath } = setup();
  stub(runner).impl = async () => {
    proc.emit("SIGINT", "SIGINT");
    proc.emit("SIGINT", "SIGINT");
    return { sha: "reviewed", stdout: "done", verification: "" };
  };
  await start();
  assert.ok(proc.exits.length && proc.exits.every((c) => c === 130));
  assert.match(
    readFileSync(logPath, "utf8"),
    /run ended: interrupted \(forced\)/,
  );
});

for (const event of ["uncaughtException", "unhandledRejection"])
  test(`${event} ends the run as crashed: toddler bug with exit 1, a stack and no lock`, async () => {
    const { start, proc, runner, lockPath, logPath, caffeinate } = setup();
    const seen: unknown[] = [];
    const impl = stub(runner).impl;
    stub(runner).impl = async (job, provider, role, prompt) => {
      const quiet = console.error;
      console.error = () => {};
      proc.emit(event, new Error("boom"));
      console.error = quiet;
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
  });
