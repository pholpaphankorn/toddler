import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { liveTest } from "../../src/runner/live-test.ts";
import { fixture, stub } from "../runner-fixture.ts";
import { NoneForge } from "../../src/forge/none.ts";
import { command } from "../../src/process.ts";
import { FilesTracker } from "../../src/tracker/index.ts";

test("live test runs on the pinned landed commit and returns its output and failure", async () => {
  const root = mkdtempSync(join(process.cwd(), "live-test-fixture-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    writeFileSync(join(root, "version"), "landed");
    mkdirSync(join(root, ".sandcastle"));
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({ liveTest: "cat version; echo live-tail >&2; exit 1" }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    const sha = git("rev-parse", "HEAD");
    git("branch", "-M", "main");
    git("checkout", "-qb", "toddler/local-271");
    writeFileSync(join(root, "version"), "issue branch");
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({ liveTest: "echo unreviewed; exit 1" }),
    );
    git("commit", "-qam", "issue");
    assert.equal((await new NoneForge(root).base()).branch, "main");
    const result = await liveTest(root, sha, new AbortController().signal);
    assert.ok(result);
    assert.equal(result.passed, false);
    assert.match(result.tail, /landed/);
    assert.match(result.tail, /live-tail/);
    assert.doesNotMatch(result.tail, /issue branch/);
    assert.doesNotMatch(result.tail, /unreviewed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("interrupt stops the live command and its descendants before cleanup", async () => {
  const root = mkdtempSync(join(process.cwd(), "live-test-fixture-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    mkdirSync(join(root, ".sandcastle"));
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({ liveTest: "sleep 30 & wait" }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 500);
    await assert.rejects(
      liveTest(root, git("rev-parse", "HEAD"), controller.signal),
      { name: "AbortError" },
    );
    clearTimeout(timer);
    assert.equal(
      git("worktree", "list", "--porcelain")
        .split("\n")
        .filter((line) => line.startsWith("worktree ")).length,
      1,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the run deadline cancels a hung live test without starting a session", async () => {
  const root = mkdtempSync(join(process.cwd(), "live-test-fixture-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    mkdirSync(join(root, ".sandcastle"));
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({ liveTest: "sleep 30 & wait" }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    const { runner } = fixture({ loops: ["testing"] }, root);
    runner.gitCommand = command;
    runner.deadline = Date.now() + 91 * 60_000;
    runner.scheduler.clock.wait = async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    };
    let started = false;
    stub(runner).run = async () => {
      started = true;
      throw new Error("unexpected stage");
    };
    const tracked: Promise<void>[] = [];
    runner.startFinder("main", git("rev-parse", "HEAD"), (p) =>
      tracked.push(p),
    );
    await Promise.all(tracked);
    assert.equal(started, false);
    assert.equal(
      git("worktree", "list", "--porcelain")
        .split("\n")
        .filter((line) => line.startsWith("worktree ")).length,
      1,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a failed live test reaches the testing session and yields one finding", async () => {
  const root = mkdtempSync(join(process.cwd(), "live-test-fixture-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    writeFileSync(join(root, "version"), "landed");
    mkdirSync(join(root, ".sandcastle"));
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({ liveTest: "cat version; echo failure-tail; exit 1" }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    const sha = git("rev-parse", "HEAD");
    git("branch", "-M", "main");
    const { runner } = fixture(
      {
        loops: ["testing"],
        liveTest: "cat version; echo failure-tail; exit 1",
      },
      root,
    );
    runner.gitCommand = command;
    runner.tracker = new FilesTracker(root);
    runner.forge = new NoneForge(root);
    let prompt = "";
    stub(runner).run = async (request) => {
      prompt = request.prompt;
      return {
        log: "",
        sha,
        stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
        verification: "",
      };
    };
    const tracked: Promise<void>[] = [];
    runner.startFinder("main", sha, (p) => tracked.push(p));
    await Promise.all(tracked);
    assert.match(prompt, /landed/);
    assert.match(prompt, /failure-tail/);
    const filed = await runner.tracker.issues();
    assert.equal(filed.length, 1);
    assert.match(filed[0]!.body ?? "", /failure-tail/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a failed live test with blank output still files a finding", async () => {
  const root = mkdtempSync(join(process.cwd(), "live-test-fixture-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    mkdirSync(join(root, ".sandcastle"));
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({ liveTest: "printf '   '; exit 1" }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    const sha = git("rev-parse", "HEAD");
    const { runner } = fixture({ loops: ["testing"] }, root);
    runner.gitCommand = command;
    const filed: { actual: string }[] = [];
    runner.tracker.createFinding = async (finding) => {
      filed.push(finding);
      return { number: 1 };
    };
    stub(runner).run = async () => ({
      log: "",
      sha,
      stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
      verification: "",
    });
    const tracked: Promise<void>[] = [];
    runner.startFinder("main", sha, (p) => tracked.push(p));
    await Promise.all(tracked);
    assert.equal(filed.length, 1);
    assert.match(filed[0]!.actual, /produced no output/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
