import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { bubblewrapSkip } from "../../bubblewrap.ts";
import {
  dockerSandboxFix,
  isSandboxRoot,
  sandboxName,
} from "../../../src/infrastructure/sandbox/index.ts";

test("the sandbox is chosen by platform", () => {
  assert.equal(sandboxName("darwin"), "Seatbelt");
  assert.equal(sandboxName("linux"), "Bubblewrap");
});

test("both sandboxes' private roots are recognised", () => {
  assert.ok(isSandboxRoot("sandcastle-seatbelt-abc"));
  assert.ok(isSandboxRoot("sandcastle-bwrap-abc"));
  assert.ok(!isSandboxRoot("sandcastle-other-abc"));
});

// Sandcastle checks Bubblewrap once per process, so each case is its own process.
const checkIn = (platform: string, path?: string, inContainer?: boolean) => {
  const script = fileURLToPath(
    new URL("../../../src/infrastructure/sandbox/choose.ts", import.meta.url),
  );
  try {
    const out = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { checkSandbox } from ${JSON.stringify(script)};
try { console.log("OK " + await checkSandbox(${JSON.stringify(platform)}, ${JSON.stringify(inContainer)})); }
catch (e) { console.log("FAIL " + e.message); }`,
      ],
      {
        encoding: "utf8",
        env: path === undefined ? process.env : { ...process.env, PATH: path },
      },
    );
    return out.trim();
  } catch (error) {
    return String((error as { stdout?: string }).stdout ?? error);
  }
};

test(
  "doctor's sandbox row fails with the fix command when user namespaces are blocked",
  { skip: process.platform !== "linux" && "Bubblewrap runs only on Linux" },
  () => {
    const bin = mkdtempSync(join(tmpdir(), "fake-bwrap-"));
    try {
      writeFileSync(
        join(bin, "bwrap"),
        "#!/bin/sh\necho 'bwrap: No permissions to create new namespace' >&2\nexit 1\n",
      );
      chmodSync(join(bin, "bwrap"), 0o755);
      const row = checkIn("linux", `${bin}:${process.env.PATH}`, false);
      assert.match(row, /^FAIL /);
      assert.match(row, /sudo apparmor_parser/);
      assert.doesNotMatch(row, /docker run/);
      const inDocker = checkIn("linux", `${bin}:${process.env.PATH}`, true);
      assert.match(inDocker, /^FAIL /);
      assert.ok(inDocker.includes(dockerSandboxFix));
      assert.match(inDocker, /docker run --security-opt seccomp=unconfined/);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  },
);

test(
  "doctor's sandbox row passes on a runner where Bubblewrap works",
  { skip: bubblewrapSkip },
  () => {
    assert.match(checkIn("linux"), /^OK Bubblewrap available /);
  },
);

test(
  "Bubblewrap is refused, never bypassed, where it cannot run",
  { skip: process.platform === "linux" && "Linux may have Bubblewrap" },
  () => {
    assert.match(checkIn("linux"), /^FAIL /);
  },
);
