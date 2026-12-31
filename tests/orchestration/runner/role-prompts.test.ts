// The README: roles.<role>.prompt names a project file that replaces that role's instructions, and the workflow rules are still appended. Before, only implementation and review read it.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { config, fixture, fillSlots } from "../../runner-fixture.ts";
import {
  command,
  projectInstructions,
} from "../../../src/infrastructure/utils/index.ts";
import {
  defaults,
  loadConfig,
  type Config,
  type Role,
} from "../../../src/domain/config/index.ts";
import { FINDINGS_TAG } from "../../../src/domain/findings/index.ts";
import type { State } from "../../../src/domain/jobs/index.ts";
import {
  charters,
  defaultRoles,
  finderPrompt,
} from "../../../src/orchestration/finders/index.ts";
import {
  PrivateVault,
  securityPrompt,
} from "../../../src/orchestration/security/index.ts";
import { refactoringPrompt } from "../../../src/orchestration/refactoring/index.ts";
import {
  planPrompt,
  skillText,
} from "../../../src/orchestration/planning/index.ts";
import { rolePrompt } from "../../../src/orchestration/runner/agents/prompts.ts";
import { captureConsole } from "../../capture-console.ts";

const own = {
  testing:
    "Explore the command line first: a crash or a wrong exit code is a defect.",
  security:
    "Focus on how uploaded files are parsed; report only flaws you can reach.",
  refactoring:
    "Prefer splitting long modules over renaming; this codebase keeps one job per file.",
};

const landedJobs = (n: number): State["jobs"] =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [
      i + 1,
      {
        number: i + 1,
        branch: `toddler/issue-${i + 1}`,
        baseBranch: "main",
        baseSha: "base",
        status: "landed",
        reviewRounds: 0,
        mergeFixRounds: 0,
      },
    ]),
  );

test("each finder session of a project that sets roles.<role>.prompt starts with its file instead of the bundled instructions, and keeps the host's rules and data", async () => {
  const root = mkdtempSync(join(tmpdir(), "finder-role-prompts-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  writeFileSync(join(root, "AGENTS.md"), "# A\n");
  mkdirSync(join(root, ".sandcastle/prompts"), { recursive: true });
  for (const [role, text] of Object.entries(own))
    writeFileSync(join(root, `.sandcastle/prompts/${role}.md`), `${text}\n`);
  writeFileSync(
    join(root, ".sandcastle/config.json"),
    JSON.stringify({
      forge: "none",
      roles: Object.fromEntries(
        Object.keys(own).map((role) => [
          role,
          { prompt: `.sandcastle/prompts/${role}.md` },
        ]),
      ),
    }),
  );
  git("add", ".");
  git("commit", "-qm", "base");
  git("branch", "-M", "main");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const sha = git("rev-parse", "HEAD");
  const { runner, fakeStage } = fixture(
    {
      loops: ["testing", "refactoring", "security"],
      roles: loadConfig(root).roles,
    },
    {
      root,
      git: () => command,
      state: {
        repository: config.repository,
        jobs: landedJobs(10),
        // The weekly red team is not due here, so the security session is the threat model alone.
        lastRedTeam: new Date().toISOString(),
      } as never,
      finderRoles: (host) =>
        defaultRoles(host, {
          securityScan: async () => ({ alerts: [], failed: [] }),
        }),
    },
  );
  // The testing session runs on the review role's models.
  const sessionOf = { review: "testing", security: "security" } as Record<
    string,
    string
  >;
  const prompts: Record<string, string> = {};
  fakeStage.run = async (request) => {
    prompts[sessionOf[request.role] ?? request.role] = request.prompt;
    return {
      log: "",
      sha: "base",
      stdout: `<${FINDINGS_TAG}>{"findings":[]}</${FINDINGS_TAG}>`,
      verification: "",
    };
  };
  const quiet = captureConsole();
  try {
    for (let fill = 0; fill < 3; fill++) {
      const tracked: Promise<void>[] = [];
      await fillSlots(runner, "main", (p) => tracked.push(p));
      await Promise.all(tracked);
    }
  } finally {
    quiet.restore();
  }
  assert.deepEqual(Object.keys(prompts).sort(), [
    "refactoring",
    "security",
    "testing",
  ]);
  const { testing, security, refactoring } = prompts as Record<
    keyof typeof own,
    string
  >;
  assert.ok(testing.startsWith(`${own.testing}\n`), testing);
  assert.ok(!testing.includes("You are the testing role."));
  assert.ok(testing.includes(`The base is \`${sha}\` (\`main\`).`));
  assert.ok(testing.includes(`5. ${charters[4]}`));
  assert.ok(testing.includes("`Charter: red base`"));
  assert.ok(testing.includes(`<${FINDINGS_TAG}>`));
  assert.ok(security.startsWith(`${own.security}\n`), security);
  assert.ok(!security.includes("You are a read-only security finder."));
  assert.ok(security.includes("Weekly threat model of toddler's data flows."));
  assert.ok(security.includes(`<${FINDINGS_TAG}>`));
  assert.ok(refactoring.startsWith(`${own.refactoring}\n`), refactoring);
  assert.ok(!refactoring.includes("You are the refactoring role"));
  assert.ok(refactoring.includes(`Review \`${sha}\` (\`main\`).`));
  assert.ok(refactoring.includes(`<${FINDINGS_TAG}>`));
});

// The README tells a project to copy a role's bundled instructions.md and edit it, so the copy must give what the bundled file gives: nothing the host fills in may live there.
test("a verbatim copy of a role's bundled instructions set as roles.<role>.prompt gives the bundled prompt, for every role", async () => {
  const root = mkdtempSync(join(tmpdir(), "copied-role-prompts-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const sha = "43c962173c2e575a418cdb93a861004af144a3d4";
  const withFile = (role: Role, file: string | undefined): Config => ({
    ...config,
    roles: { ...config.roles, [role]: { ...config.roles[role], prompt: file } },
  });
  const input = {
    issues: [
      {
        number: 7,
        title: "Add retry to fetch",
        body: "Retry.",
        labels: ["toddler"],
        blockers: [],
      },
    ],
    jobs: {},
    settings: { loops: ["implement-review"], stageTimeoutMinutes: 180 },
  };
  const render: Record<Role, (file?: string) => Promise<string>> = {
    implementation: (file) =>
      rolePrompt(
        { root, config: withFile("implementation", file) },
        "implementation",
      ),
    review: (file) =>
      rolePrompt({ root, config: withFile("review", file) }, "review"),
    testing: async (file) =>
      finderPrompt(
        await projectInstructions(root, file),
        "main",
        sha,
        "2026-12-20T01:00:00.000Z",
      ),
    planning: async (file) =>
      planPrompt(
        await projectInstructions(root, file),
        skillText(defaults.roles.planning.skills),
        input,
      ),
    security: async (file) =>
      securityPrompt(
        await projectInstructions(root, file),
        { reason: "threat-model" },
        new PrivateVault(),
      ),
    refactoring: async (file) =>
      refactoringPrompt(await projectInstructions(root, file), "main", sha, [
        { file: "src/main.ts", commits: 12, churn: 240, size: 301 },
      ]),
  };
  for (const role of Object.keys(render) as Role[]) {
    copyFileSync(
      fileURLToPath(
        new URL(`../../../prompts/${role}/instructions.md`, import.meta.url),
      ),
      join(root, `${role}.md`),
    );
    assert.equal(
      await render[role](`${role}.md`),
      await render[role](),
      `${role}: a copy of prompts/${role}/instructions.md differs from it`,
    );
  }
});
