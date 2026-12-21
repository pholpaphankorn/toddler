// The stage sandbox once mounted only vendor/skills, so toddler's own skills in skills/ were linked into the agent's home but refused there (Operation not permitted on macOS). Starts the real sandbox `toddler run` gives its stages, on a disposable repository; no model is called.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox } from "@ai-hero/sandcastle";
import { sandboxedStage } from "../../../src/entry/cli/run.ts";
import {
  indexSkills,
  ownSkillsPath,
  skillLinks,
} from "../../../src/infrastructure/utils/index.ts";
import { fakeClock } from "../../fakes.ts";
import { sandboxSkip } from "../../native-sandbox.ts";
import { config } from "../../runner-fixture.ts";

// A role may list any indexed skill and no other, so reading every one covers every list.
test(
  "every skill a role can list is readable inside the stage sandbox",
  { timeout: 60_000, skip: sandboxSkip },
  async (t) => {
    const index = indexSkills();
    assert.ok(
      [...index.values()].some((folder) =>
        folder.startsWith(`${ownSkillsPath}/`),
      ),
      "the index holds no skill from skills/",
    );
    const top = mkdtempSync(join(tmpdir(), "toddler-stage-skills-"));
    t.after(() => rmSync(top, { recursive: true, force: true }));
    const root = join(top, "repo");
    execFileSync("git", ["init", "-q", "-b", "main", root]);
    execFileSync("git", [
      "-C",
      root,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "base",
    ]);
    const stage = await sandboxedStage(config, root, fakeClock());
    const sandbox = await createSandbox({
      cwd: root,
      branch: "toddler/skills",
      sandbox: stage.sandboxProvider,
    });
    try {
      const names = [...index.keys()];
      const linked = await sandbox.exec(`umask 077; ${skillLinks(names)}`);
      assert.equal(linked.exitCode, 0, linked.stderr);
      const problems: string[] = [];
      for (const name of names) {
        const text = readFileSync(join(index.get(name)!, "SKILL.md"), "utf8");
        for (const provider of [".claude", ".agents"]) {
          const read = await sandbox.exec(
            `cat "$HOME/${provider}/skills/${name}/SKILL.md"`,
          );
          if (read.exitCode !== 0 || read.stdout !== text)
            problems.push(`${provider} ${name} unreadable: ${read.stderr}`);
        }
      }
      assert.deepEqual(problems, []);
    } finally {
      await sandbox.close();
    }
  },
);
