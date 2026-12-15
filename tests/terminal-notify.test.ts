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

const notifyTerminal = notify;

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("notification did not finish");
}

test("an attached background run rings with redirected streams", () => {
  const dir = mkdtempSync(join(tmpdir(), "toddler-terminal-"));
  const device = join(dir, "device");
  writeFileSync(device, "");
  const ps = join(dir, "ps");
  writeFileSync(ps, "#!/bin/sh\nprintf 'S+\\n'\n");
  chmodSync(ps, 0o755);
  const path = process.env.PATH;
  try {
    process.env.PATH = `${dir}:${path}`;
    notify(() => assert.fail("unexpected error"), {
      device,
      terminal: "Other",
    });
    assert.equal(readFileSync(device, "utf8"), "\x07");
    writeFileSync(device, "");
    writeFileSync(ps, "#!/bin/sh\nprintf 'S\\n'\n");
    notify(() => assert.fail("unexpected error"), {
      device,
      terminal: "Other",
    });
    assert.equal(readFileSync(device, "utf8"), "\x07");
  } finally {
    process.env.PATH = path;
  }
});

test("discovers the attached controlling terminal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "toddler-terminal-"));
  const device = join(dir, "device"),
    calls = join(dir, "calls"),
    psCalls = join(dir, "ps-calls");
  writeFileSync(device, "");
  writeFileSync(
    join(dir, "ps"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${psCalls}'\nprintf 'ttys007\\n'\n`,
  );
  writeFileSync(
    join(dir, "osascript"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${calls}'\n`,
  );
  chmodSync(join(dir, "ps"), 0o755);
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
    await waitFor(
      () =>
        existsSync(calls) &&
        readFileSync(calls, "utf8").includes("/dev/ttys007"),
    );
    assert.match(readFileSync(calls, "utf8"), /\/dev\/ttys007/);
    assert.equal(
      readFileSync(psCalls, "utf8"),
      `-o\ntty=\n-p\n${process.pid}\n`,
    );
  } finally {
    process.env.PATH = path;
    if (isTTY) Object.defineProperty(process.stdin, "isTTY", isTTY);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  }
});
test("rings the terminal and focuses its tab", async () => {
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
  await waitFor(() => existsSync(calls));
  assert.equal(readFileSync(device, "utf8"), "\u0007");
  assert.match(readFileSync(calls, "utf8"), /Terminal/);
  assert.match(readFileSync(calls, "utf8"), /ttys007/);
  assert.deepEqual(logs, []);
});

test("iTerm uses its own script; unknown terminals only ring", async () => {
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
  await waitFor(() => existsSync(calls));
  assert.equal(readFileSync(device, "utf8"), "\u0007");
  assert.match(readFileSync(calls, "utf8"), /iTerm/);
  assert.match(readFileSync(calls, "utf8"), /ttys008/);
  const before = readFileSync(calls, "utf8");
  writeFileSync(device, "");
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
  test(`logs ${reason} and still rings`, async () => {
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
    await waitFor(() => logs.length > 0);
    assert.equal(readFileSync(device, "utf8"), "\u0007");
    assert.match(logs.join("\n"), new RegExp(reason.replace(/[()]/g, "\\$&")));
  });
}

test("a run without a terminal does not write or fail", () => {
  const dir = mkdtempSync(join(tmpdir(), "toddler-terminal-"));
  const device = join(dir, "missing");
  const logs: string[] = [];
  notifyTerminal((line) => logs.push(line), { device });
  assert.match(logs.join("\n"), /terminal notification:.*ENOENT/);
  assert.equal(existsSync(device), false);
});
