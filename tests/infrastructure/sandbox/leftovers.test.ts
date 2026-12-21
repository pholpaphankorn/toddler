import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cleanLeftovers,
  findLeftovers,
  heldBy,
  type Leftover,
} from "../../../src/infrastructure/sandbox/index.ts";

const DAY = 86_400_000;
const mk = (
  path: string,
  kind: Leftover["kind"] = "preserved-worktree",
): Leftover => ({ kind, path });

async function run(
  ages: Record<string, number>,
  o: { held?: string[]; dirty?: string[] } = {},
) {
  const gone: string[] = [];
  const report = await cleanLeftovers(
    Object.keys(ages).map((p) => mk(p)),
    {
      now: 100 * DAY,
      ageMs: (p) => ages[p] * DAY,
      held: (l) => (o.held ?? []).includes(l.path),
      isDirty: async (l) => (o.dirty ?? []).includes(l.path),
      remove: async (l) => void gone.push(l.path),
    },
  );
  return { report, gone };
}

test("eight days old is removed, six days old is kept", async () => {
  const { report, gone } = await run({ old: 8, young: 6 });
  assert.deepEqual(gone, ["old"]);
  assert.deepEqual(
    report.removed.map((l) => l.path),
    ["old"],
  );
});

test("a leftover a live run holds is kept", async () => {
  const { report, gone } = await run({ a: 8 }, { held: ["a"] });
  assert.deepEqual(gone, []);
  assert.deepEqual(report, { removed: [], needsDecision: [] });
});

test("a preserved worktree with edits is kept and listed", async () => {
  const { report, gone } = await run({ a: 8 }, { dirty: ["a"] });
  assert.deepEqual(gone, []);
  assert.deepEqual(
    report.needsDecision.map((l) => l.path),
    ["a"],
  );
});

test("a dirty verify worktree is removed", async () => {
  const gone: string[] = [];
  const report = await cleanLeftovers([mk("v", "verify-worktree")], {
    ageMs: () => 8 * DAY,
    held: () => false,
    isDirty: async () => true,
    remove: async (l) => void gone.push(l.path),
  });
  assert.deepEqual(gone, ["v"]);
  assert.equal(report.needsDecision.length, 0);
});

// Real git, real folders, real age/dirty/remove: only the live-process list is passed in.
test("a fixture of real leftovers: old and clean go, young, held and edited stay", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "leftover-fixture-")));
  const root = join(base, "repo");
  const tmp = join(base, "tmp");
  mkdirSync(tmp);
  mkdirSync(root);
  const git = (cwd: string, ...a: string[]) =>
    execFileSync("git", a, { cwd, stdio: "pipe" });
  git(root, "init", "-q", "-b", "main");
  git(
    root,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "x",
  );
  const wt = (name: string, branch?: string) => {
    const p = join(root, ".sandcastle", "worktrees", name);
    git(
      root,
      "worktree",
      "add",
      "-q",
      ...(branch ? ["-b", branch, p] : ["--detach", p]),
    );
    return p;
  };
  const age = (p: string, days: number) => {
    const t = new Date(Date.now() - days * DAY);
    const walk = (q: string) => {
      if (lstatSync(q).isDirectory())
        for (const n of readdirSync(q)) walk(join(q, n));
      utimesSync(q, t, t);
    };
    walk(p);
  };
  const old = wt("toddler-local-1");
  const young = wt("toddler-local-2");
  const heldWt = wt("toddler-local-3");
  const dirty = wt("toddler-local-4");
  writeFileSync(join(dirty, "edit.txt"), "uncommitted");
  const verify = wt("toddler-verify-5-abc", "toddler/verify-5-abc");
  const sandbox = join(tmp, "sandcastle-seatbelt-xyz");
  const bwrapRoot = join(tmp, "sandcastle-bwrap-xyz");
  mkdirSync(bwrapRoot);
  writeFileSync(join(bwrapRoot, "f"), "x");
  mkdirSync(sandbox);
  writeFileSync(join(sandbox, "f"), "x");
  const merge = join(tmp, "toddler-merge-abc");
  mkdirSync(merge);
  for (const p of [old, heldWt, dirty, verify, sandbox, bwrapRoot, merge])
    age(p, 8);
  age(young, 6);

  const found = await findLeftovers(root, tmp);
  assert.deepEqual(found.map((l) => l.kind).sort(), [
    "host-temp-worktree",
    "preserved-worktree",
    "preserved-worktree",
    "preserved-worktree",
    "preserved-worktree",
    "sandbox-root",
    "sandbox-root",
    "verify-worktree",
  ]);
  const report = await cleanLeftovers(found, {
    held: heldBy([join(heldWt, "src")]),
  });
  assert.deepEqual(
    report.removed.map((l) => l.path).sort(),
    [old, verify, sandbox, bwrapRoot, merge].sort(),
  );
  assert.deepEqual(
    report.needsDecision.map((l) => l.path),
    [dirty],
  );
  for (const p of [old, verify, sandbox, bwrapRoot, merge])
    assert.equal(existsSync(p), false);
  for (const p of [young, heldWt, dirty]) assert.equal(existsSync(p), true);
  assert.equal(
    git(root, "branch", "--list", "toddler/verify-5-abc").toString().trim(),
    "",
  );
  rmSync(base, { recursive: true, force: true });
});

test("the summary lists removed leftovers and those with edits to decide", async () => {
  const { summarize } = await import("../../../src/domain/outcome/index.ts");
  const outcome = {
    stop: { kind: "no-available-issues" },
    landed: [],
    waiting: [],
    attention: [],
    quotaUnverified: [],
    leftovers: { removed: ["/a", "/b"], needsDecision: ["/c"] },
  } as unknown as Parameters<typeof summarize>[0];
  const { lines } = summarize(outcome);
  assert.ok(lines.includes("Removed leftovers: /a, /b"));
  assert.ok(
    lines.includes("Leftovers with uncommitted edits, yours to decide: /c"),
  );
});

test(
  "a sandcastle-bwrap root whose tmp holds a live process's cwd is held",
  { skip: process.platform !== "linux" && "reads /proc" },
  async () => {
    const base = mkdtempSync(join(tmpdir(), "held-bwrap-"));
    const bwrapRoot = join(base, "sandcastle-bwrap-live");
    mkdirSync(join(bwrapRoot, "tmp"), { recursive: true });
    const child = spawn("sleep", ["30"], { cwd: join(bwrapRoot, "tmp") });
    try {
      const held = heldBy([]);
      assert.equal(held({ kind: "sandbox-root", path: bwrapRoot }), true);
      child.kill();
      await new Promise((r) => child.once("exit", r));
      assert.equal(held({ kind: "sandbox-root", path: bwrapRoot }), false);
    } finally {
      child.kill();
      rmSync(base, { recursive: true, force: true });
    }
  },
);
