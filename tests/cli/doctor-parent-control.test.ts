import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const configModule = new URL("../../src/config/index.ts", import.meta.url).href;
const doctorModule = new URL("../../src/cli/doctor.ts", import.meta.url).href;
function report(
  project?: object,
  machine?: object,
  fetched = false,
  dirty = false,
) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "doctor-rules-")));
  const root = join(top, "repo"),
    home = join(top, "home");
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  mkdirSync(home);
  writeFileSync(
    join(root, ".sandcastle/config.json"),
    JSON.stringify({
      forge: fetched ? "github" : "none",
      ...(fetched ? { repository: "test/repo" } : {}),
      issues: "files",
      landing: "hold",
      parentControl: project,
    }),
  );
  writeFileSync(
    join(root, ".sandcastle/.env"),
    "DOCTOR_TEST_SECRET=hidden\nNODE_USE_ENV_PROXY=0\n",
  );
  if (machine)
    writeFileSync(join(home, "parent-control.json"), JSON.stringify(machine));
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "."],
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "base",
    ],
  ]) {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
  const bin = join(top, "bin");
  mkdirSync(bin);
  if (dirty)
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({
        forge: "none",
        issues: "files",
        landing: "hold",
        parentControl: { internet: "on" },
      }),
    );
  if (fetched) {
    const git = (args: string[]) => {
      const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const old = git(["rev-parse", "HEAD"]);
    git(["init", "--bare", join(top, "remote.git")]);
    git(["remote", "add", "origin", join(top, "remote.git")]);
    git(["push", "-u", "origin", "main"]);
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({
        forge: "github",
        issues: "files",
        landing: "hold",
        repository: "test/repo",
        parentControl: { internet: "off" },
      }),
    );
    git(["add", ".sandcastle/config.json"]);
    git([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "new base",
    ]);
    git(["push", "origin", "main"]);
    git(["reset", "--hard", old]);
    git(["update-ref", "refs/remotes/origin/main", old]);
    git([
      "symbolic-ref",
      "refs/remotes/origin/HEAD",
      "refs/remotes/origin/main",
    ]);
    writeFileSync(
      join(bin, "gh"),
      '#!/bin/sh\necho \'{"defaultBranchRef":{"name":"main"}}\'\n',
    );
    chmodSync(join(bin, "gh"), 0o755);
  }
  try {
    const script = `import { loadConfig } from ${JSON.stringify(configModule)}; import { doctor } from ${JSON.stringify(doctorModule)}; const config = loadConfig(process.cwd(), { checkSkillNames: false }); config.providers = []; await doctor(config, process.cwd());`;
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        cwd: root,
        env: {
          ...process.env,
          TODDLER_HOME: home,
          PATH: `${bin}:${process.env.PATH}`,
        },
        encoding: "utf8",
      },
    );
    return {
      output: result.stdout,
      projectFile: join(root, ".sandcastle/config.json"),
      machineFile: join(home, "parent-control.json"),
    };
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
}

test("doctor reports default parent control and blanked environment keys", () => {
  const { output } = report();
  assert.match(output, /Parent control:.*no rules.*default/i);
  assert.match(output, /Env file:.*DOCTOR_TEST_SECRET/);
});

test("doctor reads the fetched forge base instead of the stale tracking ref", () => {
  const { output, projectFile } = report({ internet: "on" }, undefined, true);
  const row = output
    .split("\n")
    .find((line) => line.includes("Parent control internet:"));
  assert.ok(
    row?.includes("internet: off") && row.includes(projectFile),
    output,
  );
});

test("doctor reports committed rules instead of uncommitted project changes", () => {
  const { output, projectFile } = report(
    { internet: "off" },
    undefined,
    false,
    true,
  );
  const rows = output
    .split("\n")
    .filter((line) => line.includes("Parent control internet:"));
  assert.equal(rows.length, 1);
  assert.ok(
    rows[0].includes("internet: off") && rows[0].includes(projectFile),
    output,
  );
});

test("doctor names the machine file when it alone sets a rule", () => {
  const { output, machineFile } = report(undefined, { internet: "off" });
  assert.ok(
    output
      .split("\n")
      .some(
        (line) =>
          line.includes("Parent control internet: off") &&
          line.includes(machineFile),
      ),
  );
  assert.match(
    output,
    /Parent control blockSites: none \(no rule set \(default\)\)/,
  );
});

test("doctor names the file whose omitted boolean makes the rule stricter", () => {
  const { output, machineFile } = report({ localhost: true }, {});
  assert.ok(
    output
      .split("\n")
      .some(
        (line) =>
          line.includes("Parent control localhost: false") &&
          line.includes(machineFile),
      ),
  );
});

test("doctor names the file that supplies omitted boolean defaults", () => {
  const { output, machineFile } = report(undefined, {});
  for (const name of ["localhost", "keychain"]) {
    const row = output
      .split("\n")
      .find((line) => line.includes(`Parent control ${name}:`));
    assert.ok(row?.includes("false") && row.includes(machineFile), output);
  }
});

test("doctor reports each resolved rule and its source files", () => {
  const { output, projectFile, machineFile } = report(
    {
      internet: "on",
      blockSites: ["project.example"],
      allowSites: ["shared.example", "project.example"],
      localhost: true,
      keychain: true,
    },
    {
      internet: "off",
      blockSites: ["machine.example"],
      allowSites: ["shared.example"],
      localhost: false,
      keychain: false,
    },
  );
  const rows = output.split("\n");
  const row = (name: string) => {
    const matches = rows.filter((line) =>
      line.includes(`Parent control ${name}:`),
    );
    assert.equal(matches.length, 1);
    return matches[0];
  };
  assert.ok(
    row("internet").includes("off") && row("internet").includes(machineFile),
  );
  assert.ok(
    row("blockSites").includes("project.example") &&
      row("blockSites").includes("machine.example") &&
      row("blockSites").includes(projectFile) &&
      row("blockSites").includes(machineFile),
  );
  assert.ok(
    row("allowSites").includes("shared.example") &&
      row("allowSites").includes(projectFile) &&
      row("allowSites").includes(machineFile),
  );
  assert.ok(
    row("localhost").includes("false") &&
      row("localhost").includes(machineFile),
  );
  assert.ok(
    row("keychain").includes("false") && row("keychain").includes(machineFile),
  );
});

test("doctor reports exactly the keys blanked by the sandbox environment", () => {
  const { output, projectFile } = report();
  const rows = output.split("\n").filter((line) => line.includes("Env file:"));
  assert.equal(rows.length, 1);
  assert.equal(
    rows[0],
    `OK   Env file: blanked in the sandbox from ${join(projectFile, "..", ".env")}: DOCTOR_TEST_SECRET; built-in and sandbox keys: CODEX_HOME, CLAUDE_CONFIG_DIR, OPENAI_API_KEY, CODEX_API_KEY, ANTHROPIC_API_KEY, GH_TOKEN, GITHUB_TOKEN, GITLAB_TOKEN, CODEX_USAGE_COMMAND, CLAUDE_USAGE_COMMAND, CLAUDE_USAGE_TOKEN_COMMAND, CLAUDE_CODE_OAUTH_TOKEN, CLAUDE_CODE_OAUTH_TOKEN_FILE, GH_TOKEN_FILE, GITHUB_TOKEN_FILE, GITLAB_TOKEN_FILE, TODDLER_PUSH_TOKEN`,
  );
});
