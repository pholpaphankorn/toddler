import test from "node:test";
import { baseAt } from "../../tracker-base.ts";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { liveTest } from "../../../src/orchestration/finders/index.ts";
import { fixture, fillSlots } from "../../runner-fixture.ts";
import { fakeClock, recordFindings } from "../../fakes.ts";
import { NoneForge } from "../../../src/adapters/forge/none.ts";
import { command } from "../../../src/infrastructure/utils/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { findLeftovers } from "../../../src/infrastructure/sandbox/index.ts";

test("invalid landed live test config is reported as a failure", async () => {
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
      JSON.stringify({ liveTest: 42 }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    const result = await liveTest(
      root,
      git("rev-parse", "HEAD"),
      new AbortController().signal,
    );
    assert.equal(result?.passed, false);
    assert.match(result!.tail, /Invalid landed liveTest command/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("live test worktrees are discoverable by the leftovers sweep", async () => {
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
      JSON.stringify({ liveTest: "sleep 30" }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    const controller = new AbortController();
    const running = liveTest(root, git("rev-parse", "HEAD"), controller.signal);
    try {
      let found = false;
      for (let i = 0; i < 100 && !found; i++) {
        const listing = git("worktree", "list", "--porcelain");
        found = (await findLeftovers(root)).some(
          (item) =>
            item.kind === "host-temp-worktree" && listing.includes(item.path),
        );
        if (!found) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(found, true);
    } finally {
      controller.abort();
      await running.catch(() => {});
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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
    assert.equal(
      (await new NoneForge(root).base()).branch,
      "toddler/local-271",
    );
    assert.equal(
      (await new NoneForge(root).base("toddler/release")).branch,
      "toddler/release",
    );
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

test("a locked worktree reports cleanup failure without losing the command result", async () => {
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
      JSON.stringify({
        liveTest: 'git worktree lock "$PWD"; echo locked-tail; exit 1',
      }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    const result = await liveTest(
      root,
      git("rev-parse", "HEAD"),
      new AbortController().signal,
    );
    assert.equal(result?.passed, false);
    assert.match(result!.tail, /locked-tail/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an offline custom base runs even while an issue branch is checked out", async () => {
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
      JSON.stringify({ liveTest: "echo trunk-tail" }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    git("branch", "-M", "trunk");
    const sha = git("rev-parse", "HEAD");
    git("checkout", "-qb", "toddler/local-123");
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({ liveTest: "echo issue-tail" }),
    );
    git("commit", "-qam", "issue");
    const { runner, fakeStage } = fixture(
      { loops: ["testing"] },
      { root, git: () => command, forge: new NoneForge(root) },
    );
    let prompt = "";
    fakeStage.run = async (request) => {
      prompt = request.prompt;
      return {
        log: "",
        sha,
        stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
        verification: "",
      };
    };
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "trunk", (p) => tracked.push(p));
    await Promise.all(tracked);
    assert.match(prompt, /trunk-tail/);
    assert.doesNotMatch(prompt, /issue-tail/);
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

test("a hung live test times out and returns its tail", async () => {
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
      JSON.stringify({ liveTest: "echo before-timeout; sleep 30" }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    const result = await liveTest(
      root,
      git("rev-parse", "HEAD"),
      new AbortController().signal,
      300,
    );
    assert.equal(result?.passed, false);
    assert.match(result!.tail, /before-timeout/);
    assert.match(result!.tail, /timed out/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an issue branch without a recorded base does not run its live command", async () => {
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
      JSON.stringify({ liveTest: "echo unreviewed-output; exit 1" }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    const sha = git("rev-parse", "HEAD");
    git("update-ref", "refs/remotes/origin/renamed-issue", sha);
    const forge = new NoneForge(root);
    forge.base = async () => ({
      branch: "",
      ref: "refs/remotes/origin/renamed-issue",
    });
    const { runner, fakeStage, tracker } = fixture(
      { loops: ["testing"] },
      { root, git: () => command, forge },
    );
    const written = recordFindings(tracker);
    let prompt = "";
    fakeStage.run = async (request) => {
      prompt = request.prompt;
      return {
        log: "",
        sha,
        stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
        verification: "",
      };
    };
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "renamed-issue", (p) => tracked.push(p));
    await Promise.all(tracked);
    assert.ok(prompt);
    assert.doesNotMatch(prompt, /unreviewed-output/);
    assert.equal(written.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a hosted finding request is submitted and the testing session starts", async () => {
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
      JSON.stringify({ liveTest: "echo hosted-tail; exit 1" }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    git("branch", "-M", "main");
    const sha = git("rev-parse", "HEAD");
    const forge = new NoneForge(root);
    let submitted = "";
    forge.deliver = async (delivery) => {
      submitted = delivery.sha;
      return { state: "waiting", url: "https://example.test/request" };
    };
    const { runner, tracker, fakeStage } = fixture(
      { loops: ["testing"] },
      {
        root,
        git: () => command,
        tracker: new FilesTracker(root),
        forge,
      },
    );
    let prompt = "";
    fakeStage.run = async (request) => {
      prompt = request.prompt;
      return {
        log: "",
        sha,
        stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
        verification: "",
      };
    };
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => tracked.push(p));
    await Promise.all(tracked);
    assert.match(prompt, /hosted-tail/);
    assert.ok(submitted);
    const again: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => again.push(p));
    await Promise.all(again);
    assert.equal(
      git("for-each-ref", "--format=%(refname)", "refs/heads/toddler")
        .split("\n")
        .filter(Boolean).length,
      1,
    );
    await tracker.readFrom(baseAt(submitted));
    const filed = await tracker.issues();
    assert.equal(filed.length, 1);
    assert.match(filed[0]!.body ?? "", /hosted-tail/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a limited run reserves time for the testing session after a live timeout", async () => {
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
      JSON.stringify({ liveTest: "echo budget-tail; sleep 30" }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    git("branch", "-M", "main");
    const sha = git("rev-parse", "HEAD");
    const { runner, tracker, fakeStage } = fixture(
      { loops: ["testing"] },
      {
        root,
        git: () => command,
        deadline: Date.now() + 90 * 60_000 + 2000,
        forge: new NoneForge(root),
        clock: fakeClock({
          wait: async (_ms, signal) => {
            await new Promise<void>((resolve) =>
              signal?.addEventListener("abort", () => resolve(), {
                once: true,
              }),
            );
          },
        }),
      },
    );
    tracker.writeFinding = async () => ({ number: 1, landed: "applied" });
    let prompt = "";
    fakeStage.run = async (request) => {
      prompt = request.prompt;
      return {
        log: "",
        sha,
        stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
        verification: "",
      };
    };
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => tracked.push(p));
    await Promise.all(tracked);
    assert.match(prompt, /budget-tail/);
    assert.match(prompt, /timed out/);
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
    git("branch", "-M", "main");
    const { runner, fakeStage } = fixture(
      { loops: ["testing"] },
      {
        root,
        git: () => command,
        forge: new NoneForge(root),
        deadline: Date.now() + 91 * 60_000,
        clock: fakeClock({
          wait: async () => {
            await new Promise((resolve) => setTimeout(resolve, 500));
          },
        }),
      },
    );
    let started = false;
    fakeStage.run = async () => {
      started = true;
      throw new Error("unexpected stage");
    };
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => tracked.push(p));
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
    const { runner, tracker, fakeStage } = fixture(
      {
        loops: ["testing"],
        liveTest: "cat version; echo failure-tail; exit 1",
      },
      {
        root,
        git: () => command,
        tracker: new FilesTracker(root),
        forge: new NoneForge(root),
      },
    );
    let prompt = "";
    fakeStage.run = async (request) => {
      prompt = request.prompt;
      return {
        log: "",
        sha,
        stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
        verification: "",
      };
    };
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => tracked.push(p));
    await Promise.all(tracked);
    assert.match(prompt, /landed/);
    assert.match(prompt, /failure-tail/);
    const filed = await tracker.issues();
    assert.equal(filed.length, 1);
    assert.match(filed[0]!.body ?? "", /failure-tail/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("invalid landed config files a finding and still starts testing", async () => {
  const root = mkdtempSync(join(process.cwd(), "live-test-fixture-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    mkdirSync(join(root, ".sandcastle"));
    writeFileSync(join(root, ".sandcastle/config.json"), "{invalid");
    git("add", ".");
    git("commit", "-qm", "base");
    git("branch", "-M", "main");
    const sha = git("rev-parse", "HEAD");
    const { runner, tracker, fakeStage } = fixture(
      { loops: ["testing"] },
      {
        root,
        git: () => command,
        tracker: new FilesTracker(root),
        forge: new NoneForge(root),
      },
    );
    let prompt = "";
    fakeStage.run = async (request) => {
      prompt = request.prompt;
      return {
        log: "",
        sha,
        stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
        verification: "",
      };
    };
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => tracked.push(p));
    await Promise.all(tracked);
    assert.match(prompt, /SyntaxError/);
    const filed = await tracker.issues();
    assert.equal(filed.length, 1);
    assert.match(filed[0]!.body ?? "", /SyntaxError/);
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
    git("branch", "-M", "main");
    const { runner, tracker, fakeStage } = fixture(
      { loops: ["testing"] },
      { root, git: () => command, forge: new NoneForge(root) },
    );
    const filed: { actual: string }[] = [];
    tracker.writeFinding = async (finding) => {
      filed.push(finding);
      return { number: 1, landed: "applied" };
    };
    fakeStage.run = async () => ({
      log: "",
      sha,
      stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
      verification: "",
    });
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => tracked.push(p));
    await Promise.all(tracked);
    assert.equal(filed.length, 1);
    assert.match(filed[0]!.actual, /produced no output/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("refused finding delivery preserves the finding and starts testing", async () => {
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
      JSON.stringify({ liveTest: "echo refused-tail; exit 1" }),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    git("branch", "-M", "main");
    const sha = git("rev-parse", "HEAD");
    const forge = new NoneForge(root);
    forge.deliver = async () => ({ state: "refused", reason: "test" });
    const { runner, fakeStage } = fixture(
      { loops: ["testing"] },
      {
        root,
        git: () => command,
        tracker: new FilesTracker(root),
        forge,
      },
    );
    let prompt = "";
    fakeStage.run = async (request) => {
      prompt = request.prompt;
      return {
        log: "",
        sha,
        stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
        verification: "",
      };
    };
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => tracked.push(p));
    await Promise.all(tracked);
    assert.match(prompt, /refused-tail/);
    assert.equal(runner.store.state.heldFindings?.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const DAY_MS = 24 * 60 * 60_000;

test("a tracker error keeps the finding for a later run", async () => {
  const root = mkdtempSync(join(process.cwd(), "live-test-fixture-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const setLiveTest = (command: string) =>
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({ liveTest: command }),
    );
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    mkdirSync(join(root, ".sandcastle"));
    setLiveTest("echo tracker-tail; exit 1");
    git("add", ".");
    git("commit", "-qm", "base");
    git("branch", "-M", "main");
    let sha = git("rev-parse", "HEAD");
    let carried: NonNullable<Parameters<typeof fixture>[1]>["state"];
    const start = Date.now();
    const attempts: string[] = [];
    const prompts: string[] = [];
    const held: (number | undefined)[] = [];
    // Each run is a fresh one over the state the last one left, a day later, when the testing baseline is due again.
    // The first run's live test fails, so its finding is written and refused; the second run's live test passes,
    // so whatever it writes is the finding carried over from the first run.
    for (let run = 0; run < 2; run++) {
      if (run === 1) {
        // The live test runs on the committed base, so the green command must be committed to be seen.
        setLiveTest("true");
        git("commit", "-qam", "green live test");
        sha = git("rev-parse", "HEAD");
      }
      const { runner, tracker, fakeStage } = fixture(
        { loops: ["testing"] },
        {
          root,
          git: () => command,
          forge: new NoneForge(root),
          state: carried,
          clock: fakeClock({ now: () => start + run * DAY_MS }),
        },
      );
      tracker.writeFinding = async (finding) => {
        attempts.push(finding.actual);
        if (attempts.length === 1) throw new Error("refused");
        return { number: attempts.length, landed: "applied" };
      };
      fakeStage.run = async (request) => {
        prompts.push(request.prompt);
        return {
          log: "",
          sha,
          stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
          verification: "",
        };
      };
      const tracked: Promise<void>[] = [];
      await fillSlots(runner, "main", (p) => tracked.push(p));
      await Promise.all(tracked);
      carried = runner.store.state;
      held.push(runner.store.state.heldFindings?.length);
    }
    assert.deepEqual(held, [1, 0]);
    assert.equal(attempts.length, 2);
    assert.match(attempts[0], /tracker-tail/);
    assert.match(attempts[1], /tracker-tail/);
    assert.match(prompts[0], /tracker-tail/);
    assert.match(prompts[1], /Live test passed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
