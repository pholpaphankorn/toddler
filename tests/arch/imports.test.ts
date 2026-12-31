import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { importsOf, repo, sources } from "./source.ts";

/** Imports that reach a file inside a folder, other than its index.ts, from outside that folder. */
function violations(root: string): string[] {
  const found: string[] = [];
  for (const file of sources(root)) {
    for (const target of importsOf(file)) {
      const folder = dirname(target);
      if (folder === resolve(root) || target.endsWith(`${sep}index.ts`))
        continue;
      if (!file.startsWith(folder + sep)) {
        found.push(`${relative(root, file)} imports ${relative(root, target)}`);
      }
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
