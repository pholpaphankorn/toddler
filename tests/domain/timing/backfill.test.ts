import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backfillTiming } from "../../../src/domain/timing/backfill.ts";

// A fixture repo with two landed issues, and old stage logs for the first.
function fixtureRepo() {
  const root = mkdtempSync(join(tmpdir(), "toddler-backfill-"));
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  const issues = join(root, ".sandcastle/specs/1-s/issues");
  mkdirSync(issues, { recursive: true });
  writeFileSync(
    join(issues, "7-first.md"),
    "---\ntitle: First\nlabels: [parallel-safe]\n---\nBody\n",
  );
  writeFileSync(join(issues, "8-second.md"), "---\ntitle: Second\n---\nBody\n");
  git("add", ".");
  git("commit", "-qm", "base");
  writeFileSync(join(root, "a.ts"), "1\n2\n3\n");
  writeFileSync(join(root, "b.ts"), "x\n");
  git("add", ".");
  git("commit", "-qm", "Fix local issue 7: First (#1)");
  writeFileSync(join(root, "a.ts"), "1\n3\n");
  git("add", ".");
  git("commit", "-qm", "Fix local issue 8: Second (#2)");
  const logs = join(root, ".sandcastle/logs");
  mkdirSync(logs, { recursive: true });
  const log = (name: string, text: string, end: number) => {
    writeFileSync(join(logs, name), text);
    utimesSync(logs + "/" + name, end / 1000, end / 1000);
  };
  log(
    "issue-7-claude-implementation-1000000.log",
    '{"model":"m-1"}\n',
    1_060_000,
  );
  log("issue-7-codex-review-1100000.log", "no model here\n", 1_130_000);
  log("issue-99-claude-review-5.log", "unlanded\n", 9);
  return { root, timing: join(root, ".sandcastle/logs/timing.jsonl") };
}

const read = (path: string) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, any>);

test("backfill writes marked stage and landed records from old logs and git, once", async () => {
  const { root, timing } = fixtureRepo();
  assert.deepEqual(await backfillTiming(root, timing), {
    issues: 1,
    stages: 2,
  });
  const got = read(timing);
  assert.ok(got.every((line) => line.backfilled === true && line.v === 1));
  assert.deepEqual(
    got
      .filter((l) => l.event.startsWith("stage") && l.issue === 7)
      .map((l) => [l.event, l.role, l.provider, l.model, l.at]),
    [
      ["stage-start", "implementation", "claude", "m-1", 1_000_000],
      ["stage-end", "implementation", "claude", "m-1", 1_060_000],
      ["stage-start", "review", "codex", "gpt-6.2-sol", 1_100_000],
      ["stage-end", "review", "codex", "gpt-6.2-sol", 1_130_000],
    ],
  );
  const landed = got.filter((l) => l.event === "landed");
  assert.deepEqual(
    landed.map((l) => [l.issue, l.files, l.added, l.removed]),
    [[7, 2, 4, 0]],
  );
  assert.deepEqual(
    got.find((l) => l.event === "picked" && l.issue === 7)!.labels,
    ["parallel-safe"],
  );
  assert.deepEqual(
    got.find((l) => l.event === "picked" && l.issue === 8),
    undefined,
  );
  assert.match(
    got.find((l) => l.event === "picked" && l.issue === 7)!.issueText,
    /title: First/,
  );

  assert.equal(
    got.find((l) => l.event === "picked")!.issueHash,
    createHash("sha256").update("First\0Body\n").digest("hex"),
  );
  assert.ok(got.every((l) => Number.isInteger(l.at)));

  // A touched log (new, fractional mtime) is still the same stage.
  const logPath = join(
    root,
    ".sandcastle/logs/issue-7-codex-review-1100000.log",
  );
  utimesSync(logPath, 1_200_000.4567, 1_200_000.4567);
  const before = readFileSync(timing, "utf8");
  assert.deepEqual(await backfillTiming(root, timing), {
    issues: 0,
    stages: 0,
  });
  assert.equal(readFileSync(timing, "utf8"), before);

  // Removing the earliest log does not make the picked line new.
  rmSync(
    join(root, ".sandcastle/logs/issue-7-claude-implementation-1000000.log"),
  );
  assert.deepEqual(await backfillTiming(root, timing), {
    issues: 0,
    stages: 0,
  });
  assert.equal(readFileSync(timing, "utf8"), before);
});

test("backfill of 63 landed issues with 324 stage logs counts 63 and 324", async () => {
  const root = mkdtempSync(join(tmpdir(), "toddler-backfill-many-"));
  const run = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  run("init", "-q", "-b", "main");
  run("config", "user.email", "t@example.com");
  run("config", "user.name", "t");
  const logs = join(root, ".sandcastle/logs");
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(root, "base"), "0\n");
  run("add", ".");
  run("commit", "-qm", "base");
  let stages = 0;
  for (let issue = 1; issue <= 63; issue++) {
    const count = issue <= 9 ? 6 : 5; // 9 * 6 + 54 * 5 = 324
    // Real log names: several roles and providers, repeated stages.
    const names = [
      ["claude", "implementation"],
      ["codex", "review"],
      ["claude", "verify"],
      ["claude", "merge-fix"],
      ["codex", "review"],
      ["claude", "review"],
    ];
    for (let i = 0; i < count; i++, stages++) {
      const [provider, role] = names[i];
      writeFileSync(
        join(logs, `issue-${issue}-${provider}-${role}-${1000 + stages}.log`),
        "{}\n",
      );
    }
    writeFileSync(join(root, `f${issue}`), "x\n");
    run("add", ".");
    run("commit", "-qm", `Fix local issue ${issue}: T (#${issue})`);
  }
  // Logs of an issue that never landed, and a non-log file, are not counted.
  writeFileSync(join(logs, "issue-900-claude-review-5.log"), "{}\n");
  writeFileSync(join(logs, "notes.txt"), "x\n");
  assert.equal(stages, 324);
  assert.deepEqual(await backfillTiming(root, join(logs, "timing.jsonl")), {
    issues: 63,
    stages: 324,
  });
});
