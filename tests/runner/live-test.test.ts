import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { liveTest } from "../../src/runner/live-test.ts";
import { fixture, stub } from "../runner-fixture.ts";

test("live test runs on the pinned landed commit and returns its output and failure", async () => {
  const root = mkdtempSync(join(process.cwd(), "live-test-fixture-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    writeFileSync(join(root, "version"), "landed");
    git("add", "version");
    git("commit", "-qm", "base");
    const sha = git("rev-parse", "HEAD");
    writeFileSync(join(root, "version"), "issue branch");
    git("commit", "-qam", "issue");
    const result = await liveTest(
      root,
      sha,
      "cat version; echo live-tail >&2; exit 1",
      new AbortController().signal,
    );
    assert.equal(result.passed, false);
    assert.match(result.tail, /landed/);
    assert.match(result.tail, /live-tail/);
    assert.doesNotMatch(result.tail, /issue branch/);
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
    git("add", "version");
    git("commit", "-qm", "base");
    const sha = git("rev-parse", "HEAD");
    const { runner } = fixture(
      {
        loops: ["testing"],
        liveTest: "cat version; echo failure-tail; exit 1",
      },
      root,
    );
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
    assert.equal(runner.found.length, 1);
    assert.match(runner.found[0]!.evidence, /failure-tail/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
