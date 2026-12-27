import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  chmodSync,
} from "node:fs";
import "../../../src/adapters/providers/index.ts";

import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("doctor reports configured stop modules", () => {
  const root = mkdtempSync(join(tmpdir(), "stop-doctor-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    mkdirSync(join(root, "bin"));
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({
        forge: "none",
        providers: ["codex"],
        roles: { implementation: { skills: [] }, review: { skills: [] } },
        sleepConditions: ["good.mjs", "missing.mjs"],
      }),
    );
    writeFileSync(join(root, "good.mjs"), "export default () => []");
    writeFileSync(
      join(root, "bin/git"),
      '#!/bin/sh\nif [ "$1" = rev-parse ]; then pwd; fi\n',
    );
    chmodSync(join(root, "bin/git"), 0o755);
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../../../src/main.ts", import.meta.url)),
        "doctor",
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 15000,
        env: { PATH: join(root, "bin"), HOME: root, TMPDIR: root },
      },
    );
    assert.match(result.stdout, /OK   Sleep condition good.mjs/);
    assert.match(
      result.stdout,
      /FAIL Sleep condition missing.mjs: Sleep condition module missing.mjs/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const doctorRanking = (ranking?: string) => {
  const root = mkdtempSync(join(tmpdir(), "ranking-doctor-"));
  try {
    mkdirSync(join(root, ".sandcastle"));
    mkdirSync(join(root, "bin"));
    writeFileSync(
      join(root, ".sandcastle/config.json"),
      JSON.stringify({
        forge: "none",
        providers: ["codex"],
        roles: { implementation: { skills: [] }, review: { skills: [] } },
        ...(ranking && { ranking }),
      }),
    );
    writeFileSync(
      join(root, "ranker.mjs"),
      "export default (i) => i.candidates.map((c) => c.provider);\n",
    );
    const git = join(root, "bin/git");
    writeFileSync(git, '#!/bin/sh\nif [ "$1" = rev-parse ]; then pwd; fi\n');
    chmodSync(git, 0o755);
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../../../src/main.ts", import.meta.url)),
        "doctor",
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 15000,
        env: { PATH: join(root, "bin"), HOME: root, TMPDIR: root },
      },
    );
    return result.stdout;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test("doctor's ranking row is a load check: built-in, project path, failure", () => {
  assert.match(doctorRanking(), /OK   Ranking: balanced \(built-in\)/);
  assert.match(
    doctorRanking("most-quota"),
    /OK   Ranking: most-quota \(built-in\)/,
  );
  assert.match(
    doctorRanking("./ranker.mjs"),
    /OK   Ranking: \.\/ranker\.mjs\n/,
  );
  assert.match(doctorRanking("quota"), /FAIL Ranking: Ranking module quota:/);
  assert.match(
    doctorRanking("missing.js"),
    /FAIL Ranking: Ranking module missing\.js/,
  );
});
