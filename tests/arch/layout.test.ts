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

// The layers each file may not import: Orchestration never reaches the command line, and a leaf reaches neither top layer.
function forbiddenFor(layer: string): string[] {
  if (layer === "Entry") return [];
  if (layer === "Orchestration") return ["Entry"];
  return [...TOP];
}

export interface Row {
  file: string;
  layer: string;
}

/** Folders under src/ whose files carry more than one layer label, with the labels they carry. */
export function mixedFolderProblems(rows: Row[]): string[] {
  const byFolder = new Map<string, Set<string>>();
  for (const r of rows) {
    const folder = dirname(r.file);
    byFolder.set(folder, (byFolder.get(folder) ?? new Set()).add(r.layer));
  }
  return [...byFolder]
    .filter(([, layers]) => layers.size > 1)
    .map(
      ([folder, layers]) =>
        `${folder} mixes layers: ${[...layers].sort().join(", ")}`,
    );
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

/** Keep path membership separate from row existence so each guard can fail on its own fixture. */
export function layerPathProblems(root: string, rows: Row[]): string[] {
  const files = sources(join(root, "src")).map((f) => repoPath(root, f));
  return [
    ...files
      .filter(
        (f) =>
          f !== "src/main.ts" &&
          !LAYERS.some((layer) => f.startsWith(`src/${layer.toLowerCase()}/`)),
      )
      .map((f) => `${f} is not under a layer folder`),
    ...files
      .filter(
        (f) =>
          f !== "src/main.ts" &&
          LAYERS.some(
            (layer) =>
              f.startsWith(`src/${layer.toLowerCase()}/`) &&
              f.slice(`src/${layer.toLowerCase()}/`.length).split("/").length <
                2,
          ),
      )
      .map((f) => `${f} is loose in its layer folder`),
    ...rows
      .filter((r) => r.file !== "src/main.ts")
      .filter(
        (r) =>
          LAYERS.find(
            (layer) => layer.toLowerCase() === r.file.split("/")[1],
          ) !== r.layer,
      )
      .map(
        (r) => `${r.file} names layer ${r.layer}, which differs from its path`,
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

/** Files that import a file in a layer they may not reach, by the layers in `rows`. */
export function directionProblems(root: string, rows: Row[]): string[] {
  const layer = new Map(rows.map((r) => [r.file, r.layer]));
  const found: string[] = [];
  for (const file of sources(join(root, "src"))) {
    const from = repoPath(root, file);
    if (!layer.has(from)) continue;
    const banned = forbiddenFor(layer.get(from)!);
    for (const target of importsOf(file)) {
      const to = repoPath(root, target);
      if (banned.includes(layer.get(to) ?? "")) {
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

test("a file imports no file in a layer its own layer forbids: leaves reach no top layer, Orchestration reaches no Entry", () => {
  assert.deepEqual(directionProblems(repo, rows), []);
});

// Spec 26's approved change 2 makes the source path authoritative for layer membership.
test("every source file is nested in its layer and job folders, and map labels match paths", () => {
  assert.deepEqual(layerPathProblems(repo, rows), []);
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

test("a file outside a layer, loose inside a layer, or mapped to another layer is caught", () => {
  const root = mkdtempSync(join(tmpdir(), "layout-paths-"));
  const paths = [
    "src/main.ts",
    "src/loose.ts",
    "src/domain/timing/index.ts",
    "src/domain/loose.ts",
    "src/orchestration/runner/index.ts",
  ];
  for (const path of paths) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, "// Owns a test fixture.\\n");
  }
  assert.deepEqual(
    layerPathProblems(root, [
      { file: "src/main.ts", layer: "Entry" },
      { file: "src/loose.ts", layer: "Entry" },
      { file: "src/domain/timing/index.ts", layer: "Domain" },
      { file: "src/domain/loose.ts", layer: "Domain" },
      { file: "src/orchestration/runner/index.ts", layer: "Domain" },
    ]),
    [
      "src/loose.ts is not under a layer folder",
      "src/domain/loose.ts is loose in its layer folder",
      "src/loose.ts names layer Entry, which differs from its path",
      "src/orchestration/runner/index.ts names layer Domain, which differs from its path",
    ],
  );
});

test("a source file without a row is caught", () => {
  const root = tree({
    "domain/job/a.ts": "// Owns a.\n",
    "domain/job/b.ts": "// Owns b.\n",
  });
  assert.deepEqual(
    rowProblems(root, [{ file: "src/domain/job/a.ts", layer: "Domain" }]),
    ["src/domain/job/b.ts has no row in the map"],
  );
});

test("a row naming a missing file, or a layer that is not one of the five, is caught", () => {
  const root = tree({ "domain/job/a.ts": "// Owns a.\n" });
  assert.deepEqual(
    rowProblems(root, [
      { file: "src/domain/job/a.ts", layer: "Domain" },
      { file: "src/domain/job/gone.ts", layer: "Domain" },
      { file: "src/domain/job/a.ts", layer: "Middle" },
    ]),
    [
      "src/domain/job/gone.ts is named in the map but does not exist",
      "src/domain/job/a.ts names layer Middle, which is not one of the five",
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

test("an Orchestration file importing an Entry file is caught", () => {
  const root = tree({
    "runner.ts": "// Owns the run loop.\nimport './cli.ts';\n",
    "cli.ts": "// Owns the command line.\n",
  });
  const rowsFor: Row[] = [
    { file: "src/runner.ts", layer: "Orchestration" },
    { file: "src/cli.ts", layer: "Entry" },
  ];
  assert.deepEqual(directionProblems(root, rowsFor), [
    "src/runner.ts [Orchestration] imports src/cli.ts [Entry]",
  ]);
});

test("a folder whose files carry two layer labels is caught; a folder with one label is not", () => {
  assert.deepEqual(
    mixedFolderProblems([
      { file: "src/entry/cli/flags.ts", layer: "Entry" },
      { file: "src/entry/cli/lock.ts", layer: "Infrastructure" },
      { file: "src/orchestration/runner/index.ts", layer: "Orchestration" },
      { file: "src/orchestration/runner/issue.ts", layer: "Orchestration" },
    ]),
    ["src/entry/cli mixes layers: Entry, Infrastructure"],
  );
});
