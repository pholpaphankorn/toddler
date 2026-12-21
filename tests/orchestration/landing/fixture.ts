import {
  fixture,
  report,
  FakeStage,
  type Seams,
} from "../../runner-fixture.ts";
import { NoneForge } from "../../../src/adapters/forge/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";

import test from "node:test";
import assert from "node:assert/strict";

import { reviewReport } from "../../../src/domain/review/verdict.ts";

import {
  command,
  type Command,
} from "../../../src/infrastructure/utils/index.ts";
import { type StageRunner } from "../../../src/orchestration/stage/index.ts";

import "../../../src/adapters/providers/index.ts";

import { type Config } from "../../../src/domain/config/index.ts";

import { type LandingRepo } from "../../landing-repo.ts";

// The branch of issue 1 as the fixture's tracker names it; every other git command goes to `git`.
export const issueOneBranch =
  (git: Command): Command =>
  async (file, args = [], options) =>
    args[0] === "branch" ? "toddler/issue-1" : git(file, args, options);

// A sandbox that answers verify commands with `verify`; each sandbox is recorded by the base it verifies.
export function verifying(
  sandboxes: string[],
  verify: (command: string) => { exitCode: number; stdout: string },
) {
  return {
    createSandbox: async (options: { baseBranch: string }) => {
      sandboxes.push(options.baseBranch);
      return {
        worktreePath: "/fixture",
        exec: async (cmd: string) => ({ stderr: "", ...verify(cmd) }),
        close: async () => ({}),
      };
    },
  };
}

// The land step verifies through the real stage; the work round is answered by `agents`.
export function splitStage(
  agents: StageRunner,
  verifier: StageRunner,
): StageRunner {
  return {
    run: (request) => agents.run(request),
    verify: (...args) => verifier.verify(...args),
  };
}

// Landing on real git: the real NoneForge unless a test scripts the forge; verify runs through a fake sandbox.
export function landing(
  repo: LandingRepo,
  verify: (command: string) => { exitCode: number; stdout: string },
  overrides: Partial<Config> = {},
  {
    agents,
    sandcastle,
    scheduler,
  }: {
    agents?: FakeStage;
    sandcastle?: Record<string, unknown>;
    scheduler?: Seams["scheduler"];
  } = {},
) {
  const sandboxes: string[] = [];
  const seams = (): Seams => ({
    scheduler,
    root: repo.root,
    git: () => command,
    forge: new NoneForge(repo.root),
    // The real files tracker closes issues in these tests; the fixture's fake never does.
    tracker: new FilesTracker(repo.root, command),
    sandcastle: sandcastle ?? verifying(sandboxes, verify),
  });
  const cfg: Partial<Config> = {
    forge: "none",
    landing: "request",
    issues: "files",
    ...overrides,
  };
  const built = agents
    ? fixture(cfg, {
        ...seams(),
        stage: splitStage(agents, fixture(cfg, seams()).stage),
      })
    : fixture(cfg, seams());
  built.state.jobs[1] = {
    number: 1,
    branch: "toddler/local-1",
    baseBranch: "main",
    baseSha: "",
    status: "approved",
    reviewRounds: 0,
    mergeFixRounds: 0,
    implementer: "codex",
    reviewer: "claude",
    reviewedSha: repo.reviewed,
    report: reviewReport(report()),
  };
  return { ...built, sandboxes, fakeStage: agents ?? built.fakeStage };
}
