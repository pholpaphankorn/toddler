// Reads the source tree for the architecture tests: its .ts files, the first line of each and the relative imports each one makes.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

export const repo = resolve(import.meta.dirname, "../..");

const IMPORT =
  /(?:import|export)\s[^;]*?from\s+["'](\.[^"']*)["']|import\(\s*["'](\.[^"']*)["']\s*\)|import\s+["'](\.[^"']*)["']/g;

/** Every .ts file under `dir`, at any depth, as absolute paths. */
export function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : e.name.endsWith(".ts")
        ? [join(dir, e.name)]
        : [],
  );
}

/** The absolute files a source file imports with a relative path. */
export function importsOf(file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(IMPORT)].map((m) =>
    resolve(dirname(file), (m[1] ?? m[2] ?? m[3])!),
  );
}

/** A path as the architecture map writes it: relative to the repository, with forward slashes. */
export function repoPath(root: string, file: string): string {
  return relative(root, file).split("\\").join("/");
}
