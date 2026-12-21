import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configCredentials } from "../src/adapters/forge/index.ts";

const github = readFileSync("docs/ci/github-actions.yml", "utf8");
const gitlab = readFileSync("docs/ci/gitlab-ci.yml", "utf8");

// Ruby ships a YAML parser; the repo has none.
const ruby = spawnSync("ruby", ["-v"]).status === 0;
const parse = (text: string) =>
  JSON.parse(
    execFileSync(
      "ruby",
      ["-ryaml", "-rjson", "-e", "puts YAML.safe_load(STDIN.read).to_json"],
      { input: text, encoding: "utf8" },
    ),
  );

const code = (text: string) =>
  text
    .split("\n")
    .filter((l) => !l.trim().startsWith("#"))
    .join("\n");

test(
  "GitHub template: triggers, safety steps and artifact",
  { skip: !ruby },
  () => {
    const wf = parse(github);
    const on = wf.on ?? wf["true"];
    assert.deepEqual(Object.keys(on).sort(), ["schedule", "workflow_dispatch"]);
    assert.ok(wf.concurrency.group);
    const job = wf.jobs.run;
    const steps = job.steps as Array<Record<string, any>>;
    const checkout = steps.find((s) =>
      String(s.uses).startsWith("actions/checkout"),
    );
    assert.equal(checkout?.with["persist-credentials"], false);
    assert.ok(
      steps.some((s) => String(s.uses).includes("create-github-app-token")),
    );
    assert.ok(
      steps.some((s) =>
        /apparmor_restrict_unprivileged_userns=0/.test(s.run ?? ""),
      ),
    );
    const upload = steps.find((s) =>
      String(s.uses).startsWith("actions/upload-artifact"),
    );
    assert.equal(upload?.with["retention-days"], 7);
    const paths = String(upload?.with.path).trim().split("\n");
    assert.deepEqual(paths, [
      ".sandcastle/logs/run-*.log",
      ".sandcastle/logs/summary-*.md",
    ]);
    const run = steps.find((s) => /run --for/.test(s.run ?? ""));
    assert.equal(run?.env.TODDLER_LOGIN, "server");
    const minutes = Number(/--for (\d+)/.exec(run?.run)?.[1]);
    assert.ok(minutes > 0 && minutes < 60 && job["timeout-minutes"] <= 360);
    assert.ok(
      steps.some(
        (s) => /stageTimeoutMinutes/.test(s.run ?? "") && /s<55/.test(s.run),
      ),
    );
  },
);

test("both templates set a commit identity for server startup", () => {
  assert.match(github, /TODDLER_GIT_NAME: \S+/);
  assert.match(github, /TODDLER_GIT_EMAIL: \S+/);
  assert.match(github, /-e TODDLER_GIT_NAME -e TODDLER_GIT_EMAIL/);
  assert.match(gitlab, /TODDLER_GIT_NAME: \S+/);
  assert.match(gitlab, /TODDLER_GIT_EMAIL: \S+/);
  assert.match(gitlab, /safe\.directory "\$CI_PROJECT_DIR"/);
});

test("GitHub secrets come from secrets as environment variables", () => {
  const body = code(github);
  assert.ok(!/pull_request/.test(body));
  assert.match(body, /CLAUDE_CODE_OAUTH_TOKEN: \$\{\{ secrets\./);
  assert.match(body, /GH_TOKEN: \$\{\{ steps\.app\.outputs\.token \}\}/);
});

test("neither template has secret flags or inline secret values", () => {
  for (const text of [github, gitlab]) {
    const body = code(text);
    assert.ok(!/--[a-z-]*(token|key|secret|password)\b/i.test(body));
    assert.ok(!/-e \w+=/.test(body), "docker -e NAME=value");
    assert.ok(
      !/(gh[pousr]_|github_pat_|glpat-|sk-ant-)[A-Za-z0-9_]{8,}/.test(body),
    );
    assert.ok(
      !/^\s*(CLAUDE_CODE_OAUTH_TOKEN|GH_TOKEN|GITLAB_TOKEN):\s*["']?[A-Za-z0-9]/m.test(
        body.replace(/: \$\{\{[^\n]*/g, ": ${{}}"),
      ),
    );
    assert.ok(!/codex/i.test(body), "no Codex");
  }
});

test(
  "GitLab template: schedule rules, resource group, timeout and artifact",
  { skip: !ruby },
  () => {
    const ci = parse(gitlab);
    const job = ci.toddler;
    assert.ok(ci.workflow.rules.some((r: any) => /schedule/.test(r.if)));
    assert.ok(job.rules.some((r: any) => /schedule/.test(r.if)));
    assert.equal(job.resource_group, "toddler");
    assert.equal(job.timeout, "3h");
    assert.equal(job.artifacts.expire_in, "7 days");
    assert.deepEqual(job.artifacts.paths, [
      ".sandcastle/logs/run-*.log",
      ".sandcastle/logs/summary-*.md",
    ]);
    const minutes = Number(/--for (\d+)/.exec(job.script.join("\n"))?.[1]);
    assert.ok(minutes > 0 && minutes < 180);
    assert.match(job.script.join("\n"), /s<170/);
    assert.equal(job.variables.TODDLER_LOGIN, "server");
  },
);

test("GitLab template documents masked variables and a project access token", () => {
  assert.match(gitlab, /masked CI\/CD variables/);
  assert.match(gitlab, /project access token/);
  assert.match(gitlab, /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.match(gitlab, /GITLAB_TOKEN/);
});

test("GitLab origin reset leaves a clone holding the job token credential-free", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-clone-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  // What GitLab's runner writes: the job token in origin's URL.
  git(
    "remote",
    "add",
    "origin",
    "https://gitlab-ci-token:jobtoken123@gitlab.example.com/g/p.git",
  );
  assert.equal((await configCredentials(dir)).length, 1);
  const line = /^\s*- (git remote set-url origin .*)$/m.exec(gitlab)?.[1];
  assert.ok(line, "reset line");
  execFileSync("sh", ["-c", line], {
    cwd: dir,
    env: {
      ...process.env,
      CI_SERVER_URL: "https://gitlab.example.com",
      CI_PROJECT_PATH: "g/p",
    },
  });
  assert.deepEqual(await configCredentials(dir), []);
});

test("GitLab template enables FF_GIT_URLS_WITHOUT_TOKENS; an included token insteadOf rewrite is what it guards against", async () => {
  assert.match(gitlab, /FF_GIT_URLS_WITHOUT_TOKENS: "true"/);
  const dir = mkdtempSync(join(tmpdir(), "ci-clone-"));
  const included = join(dir, "included-config");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git(
    "config",
    "--file",
    included,
    "url.https://gitlab-ci-token:jobtoken123@gitlab.example.com/.insteadOf",
    "https://gitlab.example.com/",
  );
  git("config", "include.path", included);
  // set-url alone cannot clear an included rewrite, so the flag must stop the runner writing it.
  assert.equal((await configCredentials(dir)).length, 1);
});
