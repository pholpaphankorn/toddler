import { test } from "node:test";
import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { projectsUnder, runParent } from "../../../src/entry/cli/parent-run.ts";

function parentFolder() {
  const dir = mkdtempSync(join(tmpdir(), "parent-"));
  for (const name of ["a", "b"]) {
    mkdirSync(join(dir, name, ".sandcastle"), { recursive: true });
    writeFileSync(join(dir, name, ".sandcastle/config.json"), "{}");
  }
  mkdirSync(join(dir, "plain"));
  return dir;
}

function fake(codes: Record<string, number>) {
  const started: { cwd: string; args: string[]; killed: string[] }[] = [];
  const spawn = ((_cmd: string, args: string[], opts: { cwd: string }) => {
    const child: any = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    const rec = { cwd: opts.cwd, args, killed: [] as string[] };
    started.push(rec);
    child.kill = (s: string) => {
      rec.killed.push(s);
      child.emit("close", null, s);
    };
    const name = basename(opts.cwd);
    if (name in codes)
      setImmediate(() => {
        child.stdout.emit("data", "hello\n");
        child.emit("close", codes[name], null);
      });
    return child;
  }) as any;
  return { spawn, started };
}

test("starts initialised children only, passes --loop, and reports each outcome", async () => {
  const dir = parentFolder();
  const projects = projectsUnder(dir);
  assert.deepEqual(
    projects.map((p) => basename(p)),
    ["a", "b"],
  );
  const { spawn, started } = fake({ a: 75, b: 0 });
  const lines: string[] = [];
  const result = await runParent({
    projects,
    args: ["run", "--loop", "review"],
    spawn,
    out: (l) => lines.push(l),
    proc: new EventEmitter() as any,
  });
  assert.deepEqual(result, [
    "a: refused (lock held by another run)",
    "b: finished",
  ]);
  assert.ok(lines.includes("[b] hello"));
  for (const s of started)
    assert.deepEqual(s.args.slice(1), ["run", "--loop", "review"]);
});

test("a failing child does not stop the others", async () => {
  const { spawn } = fake({ a: 1, b: 0 });
  const result = await runParent({
    projects: ["/x/a", "/x/b"],
    args: ["run"],
    spawn,
    out: () => {},
    proc: new EventEmitter() as any,
  });
  assert.deepEqual(result, ["a: failed (exit 1)", "b: finished"]);
});

test("a stop from the parent stops every child", async () => {
  const { spawn, started } = fake({});
  const proc = new EventEmitter() as any;
  const pending = runParent({
    projects: ["/x/a", "/x/b"],
    args: ["run"],
    spawn,
    out: () => {},
    proc,
  });
  proc.emit("SIGINT", "SIGINT");
  assert.deepEqual(await pending, ["a: stopped", "b: stopped"]);
  assert.deepEqual(
    started.map((s) => s.killed),
    [["SIGINT"], ["SIGINT"]],
  );
});
