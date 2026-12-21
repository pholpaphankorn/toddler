// The bug: several issues started at once, and sandcastle's `git worktree add` for one issue's sandbox read another issue's
// worktree while git was still adding it. It died on the empty commondir and the issue went to needs attention.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { rmSync } from "node:fs";
import * as sandcastle from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { command } from "../../../src/infrastructure/utils/index.ts";
import {
  createSandbox,
  type SandboxHost,
} from "../../../src/orchestration/stage/index.ts";
import { landingRepo } from "../../landing-repo.ts";
import { halfAdd } from "../../half-added.ts";

test("an issue's sandbox is made while another issue's worktree is still being added", async (t) => {
  const { root, top, git } = landingRepo();
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const base = git("rev-parse", "main");
  const finish = halfAdd(
    root,
    "toddler-local-4",
    join(root, ".sandcastle/worktrees/toddler-local-4"),
  );
  const waits: number[] = [];
  const host: SandboxHost = {
    config: { commandTimeoutMinutes: 1 },
    root,
    gitCommand: command,
    clock: {
      now: () => Date.now(),
      wait: async (ms) => {
        waits.push(ms);
        finish();
      },
    },
    sandcastle,
    sandboxProvider: noSandbox({ env: { HOME: top, TMPDIR: top } }),
    sweep: async () => [],
  };
  const sandbox = await createSandbox(host, "toddler/local-5", base);
  try {
    assert.equal(waits.length, 1);
    const inSandbox = (...args: string[]) =>
      git("-C", sandbox.worktreePath, ...args);
    assert.equal(inSandbox("branch", "--show-current"), "toddler/local-5");
    assert.equal(inSandbox("rev-parse", "HEAD"), base);
  } finally {
    await sandbox.close();
  }
});
