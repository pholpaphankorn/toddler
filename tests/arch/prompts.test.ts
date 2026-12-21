// Spec 27: agent text lives in prompts/ and reaches an agent only through the prompts loader.
// Checks that every prompt name in source is a literal naming an existing file or section, that nothing in prompts/ goes unused, and that only the loader makes a Prompt.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { parseSections } from "../../src/infrastructure/utils/prompts.ts";
import { repo, repoPath, sources } from "./source.ts";

const LOADER = "src/infrastructure/utils/prompts.ts";
// A call of the loader's own `prompt`, not a method of that name and not its definition.
const CALL = /(?<![\w.$])prompt\(\s*(?:"([^"$`]*)"\s*[,)])?/g;

function markdown(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? markdown(join(dir, entry.name), base)
      : entry.name.endsWith(".md")
        ? [join(dir, entry.name).slice(base.length + 1, -3)]
        : [],
  );
}

// The names a prompt file offers: the file itself when it has text above its first heading, and file#section for each heading.
function offered(root: string, problems: string[]): string[] {
  const folder = join(root, "prompts");
  return markdown(folder).flatMap((file) => {
    try {
      return [
        ...parseSections(
          readFileSync(join(folder, `${file}.md`), "utf8"),
          file,
        ),
      ].flatMap(([section, text]) =>
        section ? [`${file}#${section}`] : text.trim() ? [file] : [],
      );
    } catch (error) {
      problems.push((error as Error).message);
      return [];
    }
  });
}

export function promptProblems(root: string): string[] {
  const problems: string[] = [];
  const files = markdown(join(root, "prompts"));
  const available = new Set(offered(root, problems));
  const used = new Set<string>();
  for (const dir of ["src", "scripts"]) {
    for (const file of sources(join(root, dir))) {
      const text = readFileSync(file, "utf8");
      const path = repoPath(root, file);
      for (const match of text.matchAll(CALL)) {
        const before = text.slice(0, match.index);
        if (/function\s+$/.test(before)) continue;
        if (match[1] === undefined) {
          problems.push(
            `${path} calls prompt with a name that is not a literal`,
          );
          continue;
        }
        const name = match[1];
        used.add(name);
        if (!files.includes(name.split("#")[0]!))
          problems.push(
            `${path} names ${name}, but that prompt file does not exist`,
          );
        else if (!available.has(name))
          problems.push(
            `${path} names ${name}, but that prompt text does not exist`,
          );
      }
    }
  }
  for (const dir of ["src", "scripts", "tests"])
    for (const file of sources(join(root, dir))) {
      const path = repoPath(root, file);
      if (path === LOADER || path.startsWith("tests/arch/")) continue;
      if (/\bas\s+Prompt\b/.test(readFileSync(file, "utf8")))
        problems.push(`${path} makes a Prompt outside the loader`);
    }
  for (const name of available)
    if (!used.has(name)) problems.push(`prompts/${name} is never used`);
  return problems.sort();
}

test("every prompt name in source names a prompt, nothing in prompts/ is unused and only the loader makes a Prompt", () => {
  assert.deepEqual(promptProblems(repo), []);
});

test("a missing file, a missing section, an unused text, a computed name and a cast are caught", () => {
  const root = mkdtempSync(join(tmpdir(), "prompt-arch-"));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write(
    "prompts/role/rules.md",
    "Top.\n\n## kept\nKept.\n\n## spare\nSpare.\n",
  );
  write("prompts/orphan.md", "Orphan.\n");
  write("prompts/twice.md", "## a\nOne.\n\n## a\nTwo.\n");
  write(
    "src/domain/x/index.ts",
    [
      "// Owns x.",
      'prompt("role/rules");',
      'prompt("role/rules#kept");',
      'prompt("role/rules#gone");',
      'prompt("nowhere");',
      "prompt(`role/${name}`);",
      'prompt("role/rules#kept" + suffix);',
      "const forged = text as Prompt;",
      "",
    ].join("\n"),
  );
  write(
    LOADER,
    "// Owns the loader.\nexport function prompt() {}\nconst made = text as Prompt;\n",
  );
  write("scripts/run.ts", "// Owns a script.\nthis.prompt(1);\n");
  write("tests/x.test.ts", "// A test.\n");
  assert.deepEqual(promptProblems(root), [
    "Prompt file prompts/twice.md repeats ## a",
    "prompts/orphan is never used",
    "prompts/role/rules#spare is never used",
    "src/domain/x/index.ts calls prompt with a name that is not a literal",
    "src/domain/x/index.ts calls prompt with a name that is not a literal",
    "src/domain/x/index.ts makes a Prompt outside the loader",
    "src/domain/x/index.ts names nowhere, but that prompt file does not exist",
    "src/domain/x/index.ts names role/rules#gone, but that prompt text does not exist",
  ]);
});
