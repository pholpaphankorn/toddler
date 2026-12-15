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
import { notifyTerminal as notify } from "../src/terminal-notify.ts";

const notifyTerminal: typeof notify = (log, options) => {
  const isTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  try {
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
    notify(log, options);
  } finally {
    if (isTTY) Object.defineProperty(process.stdin, "isTTY", isTTY);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  }
};

test("redirected standard streams do not ring even if the terminal device is available", () => {
  const dir = mkdtempSync(join(tmpdir(), "toddler-terminal-"));
  const device = join(dir, "device");
  writeFileSync(device, "");
  const streams = [process.stdin, process.stdout, process.stderr];
  const descriptors = streams.map((stream) =>
    Object.getOwnPropertyDescriptor(stream, "isTTY"),
  );
  try {
    for (const stream of streams)
      Object.defineProperty(stream, "isTTY", {
        value: false,
        configurable: true,
      });
    notify(() => assert.fail("unexpected error"), { device });
    assert.equal(readFileSync(device, "utf8"), "");
  } finally {
    streams.forEach((stream, i) => {
      const descriptor = descriptors[i];
      if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
      else delete (stream as { isTTY?: boolean }).isTTY;
    });
  }
});

test("discovers the attached terminal from a standard stream", () => {
  const dir = mkdtempSync(join(tmpdir(), "toddler-terminal-"));
  const device = join(dir, "device"),
    calls = join(dir, "calls");
  writeFileSync(device, "");
  writeFileSync(
    join(dir, "tty"),
    `#!/bin/sh\nif [ /dev/fd/0 -ef '${device}' ]; then exit 1; fi\nprintf '/dev/ttys007\\n'\n`,
  );
  writeFileSync(
    join(dir, "osascript"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${calls}'\n`,
  );
  chmodSync(join(dir, "tty"), 0o755);
  chmodSync(join(dir, "osascript"), 0o755);
  const path = process.env.PATH;
  const isTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  try {
    process.env.PATH = `${dir}:${path}`;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
    notifyTerminal(() => assert.fail("unexpected error"), {
      device,
      platform: "darwin",
      terminal: "Apple_Terminal",
      osascript: join(dir, "osascript"),
    });
    assert.match(readFileSync(calls, "utf8"), /\/dev\/ttys007/);
  } finally {
    process.env.PATH = path;
    if (isTTY) Object.defineProperty(process.stdin, "isTTY", isTTY);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  }
});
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
