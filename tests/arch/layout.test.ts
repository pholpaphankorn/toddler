import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { importsOf, repo, repoPath, sources } from "./source.ts";

// The Layer column's five values, top to bottom.
const LAYERS = [
  "Entry",
  "Orchestration",
  "Domain",
  "Adapters",
  "Infrastructure",
] as const;
// Entry and Orchestration call down; the other layers are leaves and may not import either.
const TOP = new Set<string>(["Entry", "Orchestration"]);

export interface Row {
  file: string;
  layer: string;
}

/** The rows of the architecture map's table, one per file it names. */
export function mapRows(doc: string): Row[] {
  return [...doc.matchAll(/^\| `(src\/[^`]+)` +\| (\S+) +\|/gm)].map((m) => ({
    file: m[1]!,
    layer: m[2]!,
  }));
}

/** Source files under `root` with no row, and rows that name no source file. */
export function rowProblems(root: string, rows: Row[]): string[] {
  const files = sources(join(root, "src")).map((f) => repoPath(root, f));
  const named = new Set(rows.map((r) => r.file));
  return [
    ...files
      .filter((f) => !named.has(f))
      .map((f) => `${f} has no row in the map`),
    ...rows
      .filter((r) => !files.includes(r.file))
      .map((r) => `${r.file} is named in the map but does not exist`),
    ...rows
      .filter((r) => !(LAYERS as readonly string[]).includes(r.layer))
      .map(
        (r) => `${r.file} names layer ${r.layer}, which is not one of the five`,
      ),
  ];
}

/** Source files whose first line, after a `#!` line, is not a `//` purpose comment. */
export function purposeProblems(root: string): string[] {
  return sources(join(root, "src"))
    .filter((f) => {
      const lines = readFileSync(f, "utf8").split("\n");
      const first = lines[0]!.startsWith("#!") ? lines[1] : lines[0];
      return !first?.startsWith("// ");
    })
    .map((f) => `${repoPath(root, f)} does not start with a purpose line`);
}

/** Leaf files that import an Entry or Orchestration file, by the layers in `rows`. */
export function directionProblems(root: string, rows: Row[]): string[] {
  const layer = new Map(rows.map((r) => [r.file, r.layer]));
  const found: string[] = [];
  for (const file of sources(join(root, "src"))) {
    const from = repoPath(root, file);
    if (!layer.has(from) || TOP.has(layer.get(from)!)) continue;
    for (const target of importsOf(file)) {
      const to = repoPath(root, target);
      if (TOP.has(layer.get(to) ?? "")) {
        found.push(
          `${from} [${layer.get(from)}] imports ${to} [${layer.get(to)}]`,
        );
      }
    }
  }
  return found;
}

const rows = mapRows(readFileSync(join(repo, "docs/architecture.md"), "utf8"));

test("every source file has one row in the architecture map, and every row names a file", () => {
  assert.deepEqual(rowProblems(repo, rows), []);
});

test("every source file starts with its purpose line", () => {
  assert.deepEqual(purposeProblems(repo), []);
});

test("a leaf layer never imports an Entry or Orchestration file", () => {
  assert.deepEqual(directionProblems(repo, rows), []);
});

/** A throwaway source tree with the given files, relative to `src/`. */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "layout-"));
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, "src", path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
}

test("a source file without a row is caught", () => {
  const root = tree({ "a.ts": "// Owns a.\n", "b.ts": "// Owns b.\n" });
  assert.deepEqual(rowProblems(root, [{ file: "src/a.ts", layer: "Domain" }]), [
    "src/b.ts has no row in the map",
  ]);
});

test("a row naming a missing file, or a layer that is not one of the five, is caught", () => {
  const root = tree({ "a.ts": "// Owns a.\n" });
  assert.deepEqual(
    rowProblems(root, [
      { file: "src/a.ts", layer: "Domain" },
      { file: "src/gone.ts", layer: "Domain" },
      { file: "src/a.ts", layer: "Middle" },
    ]),
    [
      "src/gone.ts is named in the map but does not exist",
      "src/a.ts names layer Middle, which is not one of the five",
    ],
  );
});

test("a file whose first line is not a purpose comment is caught, and a shebang line is skipped", () => {
  const root = tree({
    "bare.ts": "import { x } from './x.ts';\n",
    "main.ts": "#!/usr/bin/env node\n// Owns the entry.\n",
  });
  assert.deepEqual(purposeProblems(root), [
    "src/bare.ts does not start with a purpose line",
  ]);
});

test("a Domain file importing an Orchestration file is caught; the reverse is allowed", () => {
  const root = tree({
    "domain.ts": "// Owns a decision.\nimport { run } from './runner.ts';\n",
    "runner.ts": "// Owns the run.\nimport { value } from './domain.ts';\n",
  });
  const rowsFor: Row[] = [
    { file: "src/domain.ts", layer: "Domain" },
    { file: "src/runner.ts", layer: "Orchestration" },
  ];
  assert.deepEqual(directionProblems(root, rowsFor), [
    "src/domain.ts [Domain] imports src/runner.ts [Orchestration]",
  ]);
});

test("an Adapters or Infrastructure file importing an Entry file is caught", () => {
  const root = tree({
    "adapter.ts": "// Owns a forge call.\nimport './cli.ts';\n",
    "cli.ts": "// Owns the command line.\n",
  });
  const rowsFor: Row[] = [
    { file: "src/adapter.ts", layer: "Adapters" },
    { file: "src/cli.ts", layer: "Entry" },
  ];
  assert.deepEqual(directionProblems(root, rowsFor), [
    "src/adapter.ts [Adapters] imports src/cli.ts [Entry]",
  ]);
});
