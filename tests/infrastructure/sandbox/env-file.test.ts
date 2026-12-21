import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  blankedSandboxEnv,
  envFileKeys,
  hostOnlyVariables,
} from "../../../src/infrastructure/sandbox/index.ts";

test("every key in the env file is blank in the sandbox env, with the host-only ones", () => {
  const root = mkdtempSync(join(tmpdir(), "env-file-"));
  mkdirSync(join(root, ".sandcastle"));
  writeFileSync(join(root, ".sandcastle/.env"), "FAKE_KEY=secret-value\n");
  const env = blankedSandboxEnv(root);
  assert.equal(env.FAKE_KEY, "");
  assert.ok(!Object.values(env).includes("secret-value"));
  for (const name of hostOnlyVariables()) assert.equal(env[name], "");
  assert.deepEqual(envFileKeys(root), ["FAKE_KEY"]);
});

test("no env file means no extra keys", () => {
  assert.deepEqual(envFileKeys(mkdtempSync(join(tmpdir(), "env-file-"))), []);
});
