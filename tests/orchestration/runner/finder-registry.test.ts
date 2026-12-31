import assert from "node:assert/strict";
import test, { after } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, fixture, fillSlots } from "../../runner-fixture.ts";
import { command } from "../../../src/infrastructure/utils/index.ts";
import { loopNames } from "../../../src/domain/config/index.ts";
import {
  defaultRoles,
  type FinderRole,
} from "../../../src/orchestration/finders/index.ts";
import type { State } from "../../../src/domain/jobs/index.ts";
import { captureConsole } from "../../capture-console.ts";

// The run's finder registry is data: a role added to it starts its session at idle, with no change to the run loop.
test("a made-up finder role starts its session at idle", async () => {
  const ran: string[] = [];
  const { runner } = fixture(
    { loops: ["made-up"] },
    {
      finderRoles: (host) => [
        {
          loop: "made-up",
          async startIfDue(baseBranch, baseSha, track) {
            return host.session(
              {
                role: "review",
                job: {
                  number: 0,
                  branch: "toddler/made-up-finder",
                  baseBranch,
                  baseSha,
                  status: "implementation",
                  reviewRounds: 0,
                  mergeFixRounds: 0,
                },
                async body() {
                  ran.push("body");
                },
                failed(error) {
                  throw error;
                },
              },
              track,
            );
          },
        },
      ],
    },
  );
  const tracked: Promise<void>[] = [];
  await fillSlots(runner, "main", (p) => tracked.push(p));
  await Promise.all(tracked);
  assert.deepEqual(ran, ["body"]);
  assert.equal(runner.activity.finding, false);
});

// Every role the built-in registry holds names a loop the config and the CLI accept, so a role cannot run where it is not selectable.
test("every built-in finder role's loop is one the config and the CLI accept", () => {
  let roles: FinderRole[] = [];
  fixture(
    { loops: ["security"] },
    {
      finderRoles: (host) => {
        roles = defaultRoles(host);
        return roles;
      },
    },
  );
  assert.ok(roles.length > 0);
  for (const role of roles)
    assert.ok((loopNames as readonly string[]).includes(role.loop), role.loop);
});

// The built-in roles' sessions, each told apart by a line only its own prompt carries.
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

const kindOf = (prompt: string) =>
  prompt.includes("Hotspots")
    ? "refactoring"
    : prompt.includes("Weekly threat model")
      ? "security"
      : prompt.includes("You are the testing role")
        ? "testing"
        : "other";

// With all three roles due in one idle run, each fill starts the first due role in run order, whatever order config lists them.
test("with every role due, the sessions start in run order: security, refactoring, then testing", async () => {
  const root = mkdtempSync(join(tmpdir(), "registry-order-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  writeFileSync(join(root, "AGENTS.md"), "# A\n");
  mkdirSync(join(root, ".sandcastle"));
  writeFileSync(join(root, ".sandcastle/config.json"), "{}");
  git("add", ".");
  git("commit", "-qm", "base");
  git("branch", "-M", "main");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const { runner, fakeStage } = fixture(
    { loops: ["testing", "refactoring", "security"] },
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
  const started: string[] = [];
  fakeStage.run = async (request) => {
    started.push(kindOf(request.prompt));
    return {
      log: "",
      sha: "base",
      stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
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
  assert.deepEqual(started, ["security", "refactoring", "testing"]);
});
