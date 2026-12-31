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

const configModule = new URL(
  "../../../src/domain/config/index.ts",
  import.meta.url,
).href;
const doctorModule = new URL(
  "../../../src/entry/cli/doctor.ts",
  import.meta.url,
).href;
function report(
  project?: object,
  machine?: object,
  fetched = false,
  dirty = false,
  options: {
    unborn?: boolean;
    server?: boolean;
    authenticatedFetch?: boolean;
    persistedHeader?: boolean;
    detached?: boolean;
    fetchUrl?: string;
  } = {},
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
    "PATH=hidden\nHOME=hidden\nTMPDIR=hidden\nDOCTOR_TEST_SECRET=hidden\nNODE_USE_ENV_PROXY=0\nHTTP_PROXY=hidden\nNO_PROXY=hidden\nGIT_AUTHOR_NAME=hidden\n",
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
  ].slice(0, options.unborn ? 1 : undefined)) {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
  const bin = join(top, "bin");
  if (options.detached)
    assert.equal(
      spawnSync("git", ["checkout", "--detach", "-q"], { cwd: root }).status,
      0,
    );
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
        parentControl: {
          internet: "off",
          blockSites: ["project.example"],
          allowSites: ["shared.example", "project.example"],
          localhost: true,
          keychain: true,
        },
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
    if (options.fetchUrl)
      git([
        "remote",
        "set-url",
        "--push",
        "origin",
        "https://github.com/test/repo",
      ]);
    if (options.fetchUrl)
      git(["remote", "set-url", "origin", options.fetchUrl]);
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
  if (options.authenticatedFetch) {
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\nif [ "$1" = remote ] && [ "$2" = get-url ] && [ "$3" != --push ]; then echo ${options.fetchUrl ?? "https://github.com/test/repo"}; exit 0; fi\nif [ "$1" = fetch ]; then\n  [ "$GIT_CONFIG_KEY_1" = credential.helper ] || exit 1\n  ${options.fetchUrl ? `exec /usr/bin/git fetch '${join(top, "remote.git")}' refs/heads/main:refs/remotes/origin/main` : ":"}\nfi\nexec /usr/bin/git "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
  }
  if (options.persistedHeader) {
    const result = spawnSync(
      "git",
      ["config", "http.extraheader", "Authorization: test"],
      { cwd: root },
    );
    assert.equal(result.status, 0);
  }
  try {
    const script = `globalThis.fetch = async () => new Response(JSON.stringify({data:{viewer:{login:"test"}}})); import { loadConfig } from ${JSON.stringify(configModule)}; import { fixture, config as fixtureConfig } from ${JSON.stringify(new URL("../../runner-fixture.ts", import.meta.url).href)}; import { connect } from ${JSON.stringify(new URL("../../../src/adapters/forge/index.ts", import.meta.url).href)}; import { serverGit } from ${JSON.stringify(new URL("../../../src/entry/cli/wiring.ts", import.meta.url).href)}; import { stageEnvironment } from ${JSON.stringify(new URL("../../../src/entry/cli/sandbox-env.ts", import.meta.url).href)}; import { doctor } from ${JSON.stringify(doctorModule)}; const config = loadConfig(process.cwd(), { checkSkillNames: false }); config.providers = []; const git = serverGit(config); const {runner} = fixture(config, {root: process.cwd(), git: () => git, forge: connect(process.cwd(), {...fixtureConfig, ...config}, git).forge}); if (${!options.unborn && !options.detached}) await runner.backlog.defaultBranch(true); console.log('RUN_SETTINGS ' + JSON.stringify({rules: runner.project.config.parentControl, env: stageEnvironment(process.cwd(), {port:1, stop:async()=>{}})})); await doctor(config, process.cwd());`;
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        cwd: root,
        env: {
          ...process.env,
          TODDLER_HOME: home,
          TODDLER_LOGIN: options.server ? "server" : "host",
          ...(options.server
            ? {
                GH_TOKEN: "test-token",
                TODDLER_GIT_NAME: "Test",
                TODDLER_GIT_EMAIL: "test@example.com",
              }
            : {}),
          PATH: `${bin}:${process.env.PATH}`,
        },
        encoding: "utf8",
        timeout: 90000,
      },
    );
    assert.ifError(result.error);
    return {
      output: result.stdout,
      settings: JSON.parse(
        result.stdout
          .split("\n")
          .find((line) => line.startsWith("RUN_SETTINGS "))!
          .slice(13),
      ),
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
  const { output, projectFile, machineFile, settings } = report(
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
    true,
  );
  const rows = output.split("\n");
  const rules = settings.rules;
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
  assert.ok(row("internet").includes(`internet: ${rules.internet}`));
  for (const name of ["localhost", "keychain"])
    assert.ok(row(name).includes(`${name}: ${rules[name]}`));
  assert.ok(row("blockSites").includes(rules.blockSites.join(", ")));
  assert.ok(
    row("allowSites").includes(
      rules.allowSites
        .map((list: string[]) => `[${list.join(", ")}]`)
        .join(" and "),
    ),
  );
  const envRows = rows.filter((line) => line.includes("Env file:"));
  assert.equal(envRows.length, 1);
  const fileKeys = envRows[0]
    .split("; built-in and sandbox keys: ")[0]
    .split(": ")
    .at(-1)!
    .split(", ");
  for (const key of [
    "DOCTOR_TEST_SECRET",
    "GIT_AUTHOR_NAME",
    "NO_PROXY",
    "HTTP_PROXY",
    "NODE_USE_ENV_PROXY",
    "PATH",
    "HOME",
    "TMPDIR",
  ]) {
    assert.equal(
      fileKeys.includes(key),
      settings.env[key] === "" && !["PATH", "HOME", "TMPDIR"].includes(key),
    );
  }
});

test("doctor reports exactly the keys blanked by the sandbox environment", () => {
  const { output, projectFile } = report();
  const rows = output.split("\n").filter((line) => line.includes("Env file:"));
  assert.equal(rows.length, 1);
  const [file, builtIn] = rows[0].split("; built-in and sandbox keys: ");
  assert.equal(
    file,
    `OK   Env file: blanked in the sandbox from ${join(projectFile, "..", ".env")}: DOCTOR_TEST_SECRET, GIT_AUTHOR_NAME, NO_PROXY`,
  );
  assert.ok(builtIn.split(", ").includes("NO_PROXY"));
  assert.ok(builtIn.split(", ").includes("no_proxy"));
});

test("doctor reports failure before the first local commit", () => {
  const { output } = report(undefined, undefined, false, false, {
    unborn: true,
  });
  assert.match(output, /FAIL Parent control:/);
});

test("doctor reports failure in a detached checkout", () => {
  const { output } = report(undefined, undefined, false, false, {
    detached: true,
  });
  assert.match(output, /FAIL Parent control:.*branch/i);
  assert.doesNotMatch(output, /OK   Parent control/);
});

test("doctor uses server identity when reporting blanked environment keys", () => {
  const { output } = report(undefined, undefined, false, false, {
    server: true,
  });
  const row = output.split("\n").find((line) => line.includes("Env file:"));
  assert.ok(row?.includes("NO_PROXY"), output);
  assert.ok(
    !row?.includes("HTTP_PROXY") && !row?.includes("GIT_AUTHOR_NAME"),
    output,
  );
});

test("doctor fetches parent rules using server credentials", () => {
  const { output } = report({ internet: "on" }, undefined, true, false, {
    server: true,
    authenticatedFetch: true,
  });
  assert.match(output, /OK   Parent control internet: off/);
});

test("doctor accepts a different fetch path with server credentials", () => {
  for (const fetchUrl of [
    "https://github.com/mirror/repo",
    "https://unrelated.example/test/repo",
    "http://github.com/test/repo",
  ]) {
    const { output } = report({ internet: "on" }, undefined, true, false, {
      server: true,
      authenticatedFetch: true,
      fetchUrl,
    });
    assert.match(output, /OK   Parent control internet: off/);
  }
});

test("doctor refuses to fetch when git configuration contains a credential", () => {
  const { output } = report({ internet: "on" }, undefined, true, false, {
    server: true,
    persistedHeader: true,
  });
  assert.match(output, /FAIL Git:.*configuration holds a credential/);
  assert.doesNotMatch(output, /OK   Parent control internet: off/);
});
