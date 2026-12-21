import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MachineStore } from "../../../src/infrastructure/utils/index.ts";
import {
  availableGate,
  linuxAvailable,
  parseFreePercentage,
  parsePressure,
  pressureGate,
  readMacPressure,
  warnOnce,
  type PressureLevel,
} from "../../../src/orchestration/stage/index.ts";
import { SessionCap } from "../../../src/orchestration/stage/index.ts";
import { renderSummary } from "../../../src/domain/outcome/index.ts";

const cap = (memory: () => Promise<string | undefined>) =>
  new SessionCap({
    store: new MachineStore({
      dir: mkdtempSync(join(tmpdir(), "mem-")),
      pids: { startTime: async () => "t" },
      pid: 1,
    }),
    cap: () => 10,
    pollMs: 2,
    memory,
  });
const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("at warning or critical no session starts; at normal the held one does; running ones carry on", async () => {
  let level: PressureLevel = "normal";
  const c = cap(pressureGate(async () => level));
  const running = await c.acquire("#1 implementer");
  for (const l of ["warning", "critical"] as const) {
    level = l;
    let started = false;
    const p = c.acquire("#2 implementer").then((r) => ((started = true), r));
    await nap(30);
    assert.equal(started, false, l);
    level = "normal";
    (await p)();
    assert.equal(started, true);
  }
  running(); // never stopped by the pressure change
  assert.equal(c.waits.length, 2);
  assert.match(c.waits[0].reason!, /memory pressure \(warning\)/);
  assert.ok(c.waits.every((w) => w.ms !== undefined));
});

test("the summary records a wait for memory pressure", () => {
  const text = renderSummary({
    stop: { kind: "idle" },
    sleptMs: 0,
    offlineMs: 0,
    rateLimitedMs: 0,
    quotaUnverified: [],
    landed: [],
    waiting: [],
    attention: [],
    slotWaits: [
      {
        what: "#4 implementer",
        ms: 3000,
        reason: "memory pressure (warning) to ease",
      },
    ],
  } as never);
  assert.match(
    text,
    /#4 implementer waited 3s for memory pressure \(warning\) to ease/,
  );
});

test("parsePressure reads the sysctl levels", () => {
  assert.equal(parsePressure("1\n"), "normal");
  assert.equal(parsePressure("2\n"), "warning");
  assert.equal(parsePressure("4\n"), "critical");
  assert.equal(parsePressure("junk"), undefined);
});

test("memory_pressure percentage maps to a level", () => {
  const out = (n: number) => `x\nSystem-wide memory free percentage: ${n}%\n`;
  assert.equal(parseFreePercentage(out(74)), "normal");
  assert.equal(parseFreePercentage(out(20)), "warning");
  assert.equal(parseFreePercentage(out(10)), "critical");
  assert.equal(parseFreePercentage("junk"), undefined);
});

test("readMacPressure falls back to memory_pressure when sysctl is refused", async () => {
  const exec = async (cmd: string) =>
    cmd === "sysctl"
      ? { out: "", error: new Error("Operation not permitted") }
      : { out: "System-wide memory free percentage: 5%\n" };
  assert.equal(await readMacPressure(exec), "critical");
});

const GB = 1024 ** 3;
const meminfo = (bytes: number) =>
  `MemTotal: 99 kB\nMemAvailable: ${bytes / 1024} kB\n`;

test("on Linux, available memory below the floor holds and above releases", async () => {
  let bytes = GB / 2;
  const gate = availableGate(
    () =>
      linuxAvailable({
        meminfo: async () => meminfo(bytes),
        cgroup: async () => undefined,
      }),
    GB,
  );
  assert.ok(await gate());
  bytes = 2 * GB;
  assert.equal(await gate(), undefined);
});

test("in a container the cgroup limit is the ceiling", async () => {
  const files: Record<string, string> = {
    "memory.max": String(4 * GB),
    "memory.current": String(3.5 * GB),
  };
  const m = {
    meminfo: async () => meminfo(64 * GB),
    cgroup: async (f: string) => files[f],
  };
  assert.equal(await linuxAvailable(m), 0.5 * GB);
  files["memory.max"] = "max";
  assert.equal(await linuxAvailable(m), 64 * GB);
  // cgroup v1 with no limit
  const v1 = {
    ...m,
    cgroup: async (f: string) =>
      ({
        "memory/memory.limit_in_bytes": "9223372036854771712",
        "memory/memory.usage_in_bytes": "5",
      })[f],
  };
  assert.equal(await linuxAvailable(v1), 64 * GB);
});

test("inactive file cache in a container does not hold sessions", async () => {
  const v2: Record<string, string> = {
    "memory.max": String(4 * GB),
    "memory.current": String(3.5 * GB),
    "memory.stat": `anon 1\ninactive_file ${3 * GB}\n`,
  };
  const m = {
    meminfo: async () => meminfo(64 * GB),
    cgroup: async (f: string) => v2[f],
  };
  assert.equal(await linuxAvailable(m), 3.5 * GB);
  const v1: Record<string, string> = {
    "memory/memory.limit_in_bytes": String(4 * GB),
    "memory/memory.usage_in_bytes": String(3.5 * GB),
    "memory/memory.stat": `total_inactive_file ${3 * GB}\n`,
  };
  assert.equal(
    await linuxAvailable({ ...m, cgroup: async (f) => v1[f] }),
    3.5 * GB,
  );
  assert.equal(await availableGate(() => linuxAvailable(m), GB)(), undefined);
});

test("a slot wait that turns into a memory wait stays one closed entry", async () => {
  let reason: string | undefined;
  const c = new SessionCap({
    store: new MachineStore({
      dir: mkdtempSync(join(tmpdir(), "mem-")),
      pids: { startTime: async () => "t" },
      pid: 1,
    }),
    cap: () => 1,
    pollMs: 2,
    memory: async () => reason,
  });
  const first = await c.acquire("#1 implementer");
  const p = c.acquire("#2 implementer");
  await nap(20); // waiting for the slot
  reason = "memory pressure (warning) to ease";
  await nap(20);
  reason = undefined;
  first();
  (await p)();
  assert.equal(c.waits.length, 1);
  assert.equal(c.waits[0].reason, "memory pressure (warning) to ease");
  assert.ok(c.waits[0].ms !== undefined);
});

test("an unreadable level is said once", () => {
  const said: string[] = [];
  const w = warnOnce((m) => said.push(m));
  w("Operation not permitted");
  w("again");
  assert.equal(said.length, 1);
  assert.match(said[0], /Operation not permitted/);
});
