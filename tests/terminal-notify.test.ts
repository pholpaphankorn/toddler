import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notifyTerminal } from "../src/terminal-notify.ts";

test("rings the terminal and focuses its tab", () => {
  const dir = mkdtempSync(join(tmpdir(), "toddler-terminal-"));
  const device = join(dir, "tty");
  const script = join(dir, "osascript");
  const calls = join(dir, "calls");
  writeFileSync(device, "");
  writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${calls}'\n`);
  chmodSync(script, 0o755);
  const logs: string[] = [];
  notifyTerminal((line) => logs.push(line), {
    device,
    tty: "/dev/ttys007",
    platform: "darwin",
    terminal: "Apple_Terminal",
    osascript: script,
  });
  assert.equal(readFileSync(device, "utf8"), "\u0007");
  assert.match(readFileSync(calls, "utf8"), /Terminal/);
  assert.match(readFileSync(calls, "utf8"), /ttys007/);
  assert.deepEqual(logs, []);
});

test("iTerm uses its own script; unknown terminals only ring", () => {
  const dir = mkdtempSync(join(tmpdir(), "toddler-terminal-"));
  const device = join(dir, "tty"),
    script = join(dir, "osascript"),
    calls = join(dir, "calls");
  writeFileSync(device, "");
  writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${calls}'\n`);
  chmodSync(script, 0o755);
  notifyTerminal(() => assert.fail("unexpected error"), {
    device,
    tty: "/dev/ttys008",
    platform: "darwin",
    terminal: "iTerm.app",
    osascript: script,
  });
  assert.equal(readFileSync(device, "utf8"), "\u0007");
  assert.match(readFileSync(calls, "utf8"), /iTerm/);
  assert.match(readFileSync(calls, "utf8"), /ttys008/);
  const before = readFileSync(calls, "utf8");
  notifyTerminal(() => assert.fail("unexpected error"), {
    device,
    tty: "/dev/ttys008",
    platform: "darwin",
    terminal: "Other",
    osascript: script,
  });
  assert.equal(readFileSync(device, "utf8"), "\u0007");
  assert.equal(readFileSync(calls, "utf8"), before);
});

for (const reason of [
  "application missing",
  "tab not found",
  "not authorized (-1743)",
]) {
  test(`logs ${reason} and still rings`, () => {
    const dir = mkdtempSync(join(tmpdir(), "toddler-terminal-"));
    const device = join(dir, "tty"),
      script = join(dir, "osascript");
    writeFileSync(device, "");
    writeFileSync(
      script,
      `#!/bin/sh\nprintf '%s\\n' '${reason}' >&2\nexit 1\n`,
    );
    chmodSync(script, 0o755);
    const logs: string[] = [];
    notifyTerminal((line) => logs.push(line), {
      device,
      tty: "/dev/ttys009",
      platform: "darwin",
      terminal: "Apple_Terminal",
      osascript: script,
    });
    assert.equal(readFileSync(device, "utf8"), "\u0007");
    assert.match(logs.join("\n"), new RegExp(reason.replace(/[()]/g, "\\$&")));
  });
}

test("a run without a terminal does not write or fail", () => {
  const dir = mkdtempSync(join(tmpdir(), "toddler-terminal-"));
  const device = join(dir, "missing");
  notifyTerminal(() => assert.fail("unexpected error"), { device });
  assert.equal(existsSync(device), false);
});
