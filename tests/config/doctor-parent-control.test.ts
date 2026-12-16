import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const configModule = new URL("../../src/config/index.ts", import.meta.url).href;
const doctorModule = new URL("../../src/cli/doctor.ts", import.meta.url).href;
function report(project?: object, machine?: object) {
  const top = mkdtempSync(join(tmpdir(), "doctor-rules-"));
  const root = join(top, "repo"),
    home = join(top, "home");
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  mkdirSync(home);
  writeFileSync(
    join(root, ".sandcastle/config.json"),
    JSON.stringify({
      forge: "none",
      issues: "files",
      landing: "hold",
      parentControl: project,
    }),
  );
  writeFileSync(join(root, ".sandcastle/.env"), "DOCTOR_TEST_SECRET=hidden\n");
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
  try {
    const script = `import { loadConfig } from ${JSON.stringify(configModule)}; import { doctor } from ${JSON.stringify(doctorModule)}; const config = loadConfig(process.cwd(), { checkSkillNames: false }); config.providers = []; await doctor(config, process.cwd());`;
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        cwd: root,
        env: { ...process.env, TODDLER_HOME: home },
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
