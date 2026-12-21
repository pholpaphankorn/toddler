import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MachineStore,
  loadMachineSettings,
  machineDefaults,
  processPids,
  writeMachineDefaults,
} from "../../../src/infrastructure/utils/index.ts";
import { loadConfig } from "../../../src/domain/config/index.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "machine-"));
const pids = (alive: Record<number, string>) => ({
  startTime: async (pid: number) => alive[pid],
});

test("two runs share the folder through one lock and never both hold it", async () => {
  const dir = tmp();
  const live = pids({ 1: "a", 2: "b" });
  const a = new MachineStore({ dir, pids: live, pid: 1 });
  const b = new MachineStore({ dir, pids: live, pid: 2 });
  let holders = 0;
  let max = 0;
  const hold = (s: MachineStore) =>
    s.withLock(async () => {
      holders++;
      max = Math.max(max, holders);
      await new Promise((r) => setTimeout(r, 15));
      holders--;
    });
  const bump = (s: MachineStore) =>
    s.update<number>("n.json", (n) => (n ?? 0) + 1);
  await Promise.all([hold(a), hold(b), hold(a), hold(b), bump(a), bump(b)]);
  assert.equal(max, 1);
  assert.equal(await a.read("n.json"), 2);
  assert.equal(existsSync(join(dir, "machine.lock")), false);
});

test("a dead holder's lock is cleared; a live holder with the same start time is respected", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "machine.lock"), "99\nold\n");
  const dead = new MachineStore({ dir, pids: pids({ 1: "a" }), pid: 1 });
  assert.equal(await dead.withLock(() => "ok"), "ok");

  writeFileSync(join(dir, "machine.lock"), "99\nold\n");
  const reused = new MachineStore({
    dir,
    pids: pids({ 1: "a", 99: "new" }),
    pid: 1,
  });
  assert.equal(await reused.withLock(() => "ok"), "ok");

  writeFileSync(join(dir, "machine.lock"), "99\nold\n");
  const live = new MachineStore({
    dir,
    pids: pids({ 1: "a", 99: "old" }),
    pid: 1,
    timeoutMs: 100,
  });
  await assert.rejects(
    live.withLock(() => 1),
    /held too long/,
  );
});

// Intent: toddler plan and run work where `ps` cannot start; macOS refuses to start the setuid `ps` inside any sandbox.
// Two programs that cannot start stand in for it: one under a plain file, whose start throws at once as the sandbox's
// EPERM does, and one that does not exist, whose start fails later.
test("where ps cannot start, a running pid has no start time and a pid that ended has none either", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "file"), "");
  const child = spawn(process.execPath, ["-e", ""]);
  await once(child, "exit");
  for (const ps of [join(dir, "file/ps"), join(dir, "missing-ps")]) {
    const pids = processPids(ps);
    assert.equal(await pids.startTime(process.pid), "", ps);
    assert.equal(await pids.startTime(child.pid!), undefined, ps);
  }
});

// Intent: spec 21's lock rule holds where start times cannot be read (a pid that runs reads as ""): a live holder's
// lock is respected and a dead holder's is cleared.
test("a run that cannot read start times respects a live holder's lock and clears a dead one's", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "machine.lock"), "99\nMon Jan  1 00:00:00 2026\n");
  const live = new MachineStore({
    dir,
    pids: pids({ 1: "", 99: "" }),
    pid: 1,
    timeoutMs: 100,
  });
  await assert.rejects(
    live.withLock(() => 1),
    /held too long/,
  );
  const dead = new MachineStore({ dir, pids: pids({ 1: "" }), pid: 1 });
  assert.equal(await dead.withLock(() => "ok"), "ok");
});

test("a project config refuses a shared limit and names the machine settings file", () => {
  const root = tmp();
  mkdirSync(join(root, ".sandcastle"));
  writeFileSync(
    join(root, ".sandcastle/config.json"),
    JSON.stringify({ forge: "none", sessionCap: 3 }),
  );
  process.env.TODDLER_HOME = join(root, "home");
  try {
    assert.throws(
      () => loadConfig(root, { checkSkillNames: false }),
      /sessionCap.*machine settings file .*home\/settings\.json/,
    );
  } finally {
    delete process.env.TODDLER_HOME;
  }
});

test("machine settings default when the file is absent, and merge when present", () => {
  const dir = join(tmp(), "none");
  assert.deepEqual(loadMachineSettings(dir), machineDefaults);
  mkdirSync(dir);
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ sessionCap: 6 }));
  assert.equal(loadMachineSettings(dir).sessionCap, 6);
  assert.equal(loadMachineSettings(dir).diskFloorGb, 10);
});

test("a write that stops part way leaves the previous file intact", async () => {
  const dir = tmp();
  const live = pids({ 1: "a" });
  await new MachineStore({ dir, pids: live, pid: 1 }).write("s.json", { v: 1 });
  const broken = new MachineStore({
    dir,
    pids: live,
    pid: 1,
    io: {
      writeFile: (p, d) => {
        writeFileSync(p, d.slice(0, 3));
        throw new Error("disk full");
      },
    },
  });
  await assert.rejects(broken.write("s.json", { v: 2 }), /disk full/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "s.json"), "utf8")), {
    v: 1,
  });
  assert.deepEqual(readdirSync(dir), ["s.json"]);
});

test("writeMachineDefaults writes the config's defaults once and keeps an existing file", () => {
  const dir = join(tmp(), "toddler");
  assert.equal(writeMachineDefaults(dir), true);
  assert.deepEqual(
    JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")),
    machineDefaults,
  );
  writeFileSync(join(dir, "settings.json"), '{"sessionCap":3}');
  assert.equal(writeMachineDefaults(dir), false);
  assert.equal(loadMachineSettings(dir).sessionCap, 3);
});
