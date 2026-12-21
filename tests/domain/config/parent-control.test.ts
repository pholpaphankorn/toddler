import { test } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../../src/domain/config/index.ts";
import { resolveParentControl } from "../../../src/domain/config/parent-control.ts";

// A real repo whose main commits `project` as the parentControl key; `home` is the machine folder.
function setup(project?: unknown, machine?: unknown) {
  const top = mkdtempSync(join(tmpdir(), "parent-control-"));
  const root = join(top, "work");
  const home = join(top, "home");
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  mkdirSync(home);
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  const write = (rules: unknown) =>
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({ repository: "o/r", parentControl: rules }),
    );
  write(project);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("add", ".");
  git("commit", "-qm", "base");
  if (machine !== undefined)
    writeFileSync(join(home, "parent-control.json"), JSON.stringify(machine));
  const load = () => {
    const saved = process.env.TODDLER_HOME;
    process.env.TODDLER_HOME = home;
    try {
      return loadConfig(root, { checkSkillNames: false });
    } finally {
      if (saved === undefined) delete process.env.TODDLER_HOME;
      else process.env.TODDLER_HOME = saved;
    }
  };
  return {
    root,
    git,
    write,
    load,
    cleanup: () => rmSync(top, { recursive: true, force: true }),
  };
}

const run = (project: unknown, machine: unknown) => {
  const s = setup(project, machine);
  try {
    return s.load().parentControl;
  } finally {
    s.cleanup();
  }
};

test("neither file: no rules", () => {
  assert.equal(run(undefined, undefined), undefined);
});

test("project file alone", () => {
  const rules = run(
    { internet: "off", blockSites: ["a.com"], localhost: true },
    undefined,
  );
  assert.deepEqual(rules, {
    internet: "off",
    blockSites: ["a.com"],
    allowSites: [],
    localhost: true,
    keychain: false,
    from: {
      internet: ["project"],
      blockSites: ["project"],
      localhost: ["project"],
      keychain: ["project"],
    },
  });
});

test("machine file alone applies to a project with no key", () => {
  const rules = run(undefined, { keychain: true, allowSites: ["*.npmjs.org"] });
  assert.equal(rules?.keychain, true);
  assert.equal(rules?.localhost, false);
  assert.deepEqual(rules?.allowSites, [["*.npmjs.org"]]);
});

test("both files: the stricter value wins for each field", () => {
  const rules = run(
    {
      internet: "on",
      blockSites: ["a.com"],
      allowSites: ["x.com", "y.com"],
      localhost: true,
      keychain: true,
    },
    {
      internet: "off",
      blockSites: ["b.com"],
      allowSites: ["y.com"],
      localhost: false,
      keychain: true,
    },
  );
  assert.equal(rules?.internet, "off");
  assert.deepEqual(rules?.blockSites, ["a.com", "b.com"]);
  assert.deepEqual(rules?.allowSites, [["x.com", "y.com"], ["y.com"]]);
  assert.equal(rules?.localhost, false);
  assert.equal(rules?.keychain, true);
});

test("a branch that edits the rules does not change what a run reads", () => {
  const s = setup({ internet: "off" });
  try {
    s.git("checkout", "-qb", "toddler/x");
    s.write({ internet: "on", localhost: true });
    s.git("commit", "-qam", "loosen");
    assert.equal(s.load().parentControl?.internet, "off");
    s.git("checkout", "-q", "main");
    s.write({ internet: "on" }); // an uncommitted edit is not read either
    assert.equal(s.load().parentControl?.internet, "off");
  } finally {
    s.cleanup();
  }
});

test("the base is found through the configured remote's HEAD, not only origin", () => {
  const s = setup(undefined, undefined);
  const dir = mkdtempSync(join(tmpdir(), "pc-home-"));
  try {
    s.git("branch", "-m", "develop");
    s.git("update-ref", "refs/remotes/upstream/develop", "HEAD");
    s.git(
      "symbolic-ref",
      "refs/remotes/upstream/HEAD",
      "refs/remotes/upstream/develop",
    );
    s.git("branch", "-m", "trunk");
    writeFileSync(join(dir, "parent-control.json"), '{"internet":"off"}');
    assert.equal(
      resolveParentControl(s.root, { dir, remote: "upstream" })?.internet,
      "off",
    );
    assert.throws(
      () => resolveParentControl(s.root, { dir }),
      /Cannot find the base branch/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    s.cleanup();
  }
});

test("a base that cannot be read is refused, naming the ref", () => {
  const s = setup({ internet: "off" });
  try {
    assert.throws(
      () => resolveParentControl(s.root, { ref: "nope" }),
      /Cannot read parentControl from nope/,
    );
  } finally {
    s.cleanup();
  }
});

test("a repo on another branch with no key and no machine file still loads", () => {
  const s = setup(undefined, undefined);
  try {
    s.git("branch", "-m", "develop");
    assert.equal(s.load().parentControl, undefined);
  } finally {
    s.cleanup();
  }
});

test("a repo with no findable base is refused when a machine file exists", () => {
  const s = setup(undefined, { internet: "off" });
  try {
    s.git("branch", "-m", "develop");
    assert.throws(() => s.load(), /Cannot find the base branch/);
  } finally {
    s.cleanup();
  }
});

test("with forge none the checked-out branch is the base, whatever its name", () => {
  const s = setup(undefined, { internet: "off" });
  try {
    writeFileSync(
      join(s.root, ".sandcastle/config.json"),
      JSON.stringify({ forge: "none", issues: "files", landing: "hold" }),
    );
    s.git("commit", "-qam", "no forge");
    s.git("branch", "-m", "trunk");
    assert.equal(s.load().parentControl?.internet, "off");
  } finally {
    s.cleanup();
  }
});

test("unparsable JSON names its file", () => {
  const s = setup(undefined, "x");
  try {
    writeFileSync(join(s.root, "../home/parent-control.json"), "{nope");
    assert.throws(() => s.load(), /parent-control\.json: /);
  } finally {
    s.cleanup();
  }
});

test("a bad value is refused naming the file and field", () => {
  assert.throws(
    () => run({ internet: "maybe" }, undefined),
    /config\.json: invalid parentControl\.internet/,
  );
  assert.throws(
    () => run(undefined, { blockSites: ["bad host"] }),
    /parent-control\.json: invalid parentControl\.blockSites/,
  );
  assert.throws(
    () => run({ localhost: "yes" }, undefined),
    /parentControl\.localhost/,
  );
});
