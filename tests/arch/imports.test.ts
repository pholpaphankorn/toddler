import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { importsOf, repo, repoPath, sources } from "./source.ts";

// Nested folders any code may import by their index.ts: a few files need one provider's own behaviour, such as where its login comes from, which the providers' shared index.ts does not offer.
const openFolders = ["adapters/providers/claude", "adapters/providers/codex"];

/** Imports that reach a folder's internal file from outside that folder, or a folder nested in a job folder (`<layer>/<job>/`) from outside that job folder. */
function violations(root: string): string[] {
  const found: string[] = [];
  for (const path of sources(root)) {
    const file = repoPath(root, path);
    for (const target of importsOf(path).map((t) => repoPath(root, t))) {
      const folders = target.split("/").slice(0, -1);
      const folder = folders.join("/");
      const job = folders.slice(0, 2).join("/");
      const outside = (dir: string) => !file.startsWith(`${dir}/`);
      const internalFile =
        folder !== "" && !target.endsWith("/index.ts") && outside(folder);
      const nestedFolder =
        folder !== job && !openFolders.includes(folder) && outside(job);
      if (internalFile || nestedFolder) found.push(`${file} imports ${target}`);
    }
  }
  return found;
}

test("outside code imports only each folder's index", () => {
  assert.deepEqual(violations(join(repo, "src")), []);
});

test("every source module loads on its own, without a circular-import crash", async () => {
  const root = join(repo, "src");
  // main.ts starts a sandbox as it loads.
  const files = sources(root).filter((f) => f !== join(root, "main.ts"));
  const failed: string[] = [];
  await Promise.all(
    files.map(
      (f) =>
        new Promise<void>((done) =>
          execFile(
            process.execPath,
            ["-e", `import(${JSON.stringify(pathToFileURL(f).href)})`],
            (error, _out, err) => {
              if (error)
                failed.push(
                  `${relative(root, f)}: ${err.split("\n").find((l) => /Error/.test(l))}`,
                );
              done();
            },
          ),
        ),
    ),
  );
  assert.deepEqual(failed, []);
});

test("an import of a folder's internal file is caught", () => {
  const root = mkdtempSync(join(tmpdir(), "imports-"));
  mkdirSync(join(root, "a"));
  mkdirSync(join(root, "b"));
  writeFileSync(
    join(root, "a", "index.ts"),
    'import { x } from "./inner.ts";\n',
  );
  writeFileSync(join(root, "a", "inner.ts"), "export const x = 1;\n");
  writeFileSync(
    join(root, "b", "index.ts"),
    'import { x } from "../a/inner.ts";\nimport "../a/index.ts";\n',
  );
  assert.deepEqual(violations(root), ["b/index.ts imports a/inner.ts"]);

  // A folder nested in a job folder is internal to the job, its index.ts included.
  const layer = join(root, "layer");
  mkdirSync(join(layer, "job", "part"), { recursive: true });
  mkdirSync(join(layer, "job", "sibling"));
  mkdirSync(join(layer, "other"));
  writeFileSync(
    join(layer, "job", "part", "index.ts"),
    "export const y = 1;\n",
  );
  writeFileSync(
    join(layer, "job", "sibling", "index.ts"),
    'import { y } from "../part/index.ts";\n',
  );
  writeFileSync(
    join(layer, "other", "index.ts"),
    'import { y } from "../job/part/index.ts";\n',
  );
  assert.deepEqual(violations(root), [
    "b/index.ts imports a/inner.ts",
    "layer/other/index.ts imports layer/job/part/index.ts",
  ]);
});

// The run loop asks the finder registry for sessions; it names no finder loop and reaches no role's folder.
test("the run loop names no finder loop and imports no role's folder", () => {
  const root = join(repo, "src", "orchestration", "runner");
  const files = sources(root);
  // Named so the guard cannot go on passing over a folder the loop has left.
  assert.ok(files.includes(join(root, "loop", "start-work.ts")));
  const loopNames = /["'`](testing|refactoring|security)["'`]/;
  assert.deepEqual(
    files.filter((file) => loopNames.test(readFileSync(file, "utf8"))),
    [],
  );
  const reached = files
    .flatMap(importsOf)
    .filter((target) =>
      /[\\/](security|refactoring|findings)[\\/]/.test(target),
    );
  assert.deepEqual(reached, []);
});
