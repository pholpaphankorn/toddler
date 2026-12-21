import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Issue 328: the README links the Dockerfile, the image's release workflow and both CI
// templates, and names toddler commands; each must resolve against what ships.
const readme = readFileSync("README.md", "utf8");

const fence = /^\s*```/;

// Lines outside fenced code blocks, and the lines inside them.
function split(text: string) {
  const prose: string[] = [];
  const code: string[] = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    if (fence.test(line)) inFence = !inFence;
    else (inFence ? code : prose).push(line);
  }
  return { prose: prose.join("\n"), code };
}

// GitHub's heading anchors: lower case, punctuation dropped, spaces to hyphens, repeats numbered.
function anchors(markdown: string): Set<string> {
  const seen = new Map<string, number>();
  const found = new Set<string>();
  for (const line of split(markdown).prose.split("\n")) {
    const heading = /^#{1,6}\s+(.*)$/.exec(line)?.[1];
    if (heading === undefined) continue;
    const base = heading
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s/g, "-");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    found.add(count ? `${base}-${count}` : base);
  }
  return found;
}

test("every relative link and heading anchor in the README resolves", () => {
  // Inline code is dropped first, so `[x](y)` written as code is not taken for a link.
  const prose = split(readme).prose.replace(/`[^`]*`/g, "");
  const links = [...prose.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!);
  const local = links.filter((target) => !/^[a-z][a-z+.-]*:/i.test(target));
  assert.ok(local.length > 0, "the README has relative links");
  const broken = local.filter((target) => {
    const [path = "", anchor] = target.split("#");
    if (path && !existsSync(resolve(path))) return true;
    if (anchor === undefined) return false;
    const file = path || "README.md";
    return !anchors(readFileSync(file, "utf8")).has(anchor);
  });
  assert.deepEqual(broken, []);
});

// The README named `src/config.ts` for the config defaults after that file became the
// src/domain/config/ folder. A path in inline code whose first folder is one of this repository's
// own must exist; dot folders such as `.sandcastle/` name the project toddler runs in.
test("every repository path the README names in inline code exists", () => {
  const folders = readdirSync(".", { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name);
  const spans = [...split(readme).prose.matchAll(/`([^`\s]+)`/g)].map(
    (m) => m[1]!,
  );
  const paths = spans.filter((span) => {
    const [first, ...rest] = span.split("/");
    return rest.length > 0 && folders.includes(first!);
  });
  assert.ok(paths.length > 0, "the README names repository paths");
  assert.deepEqual(
    paths.filter((path) => !existsSync(path)),
    [],
  );
});

// The CLI's own usage line, from an unknown command run outside any repository.
function usageAlternatives(): string[][] {
  const dir = mkdtempSync(join(tmpdir(), "readme-usage-"));
  try {
    const result = spawnSync(
      process.execPath,
      [resolve("src/main.ts"), "not-a-command"],
      {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: dir },
      },
    );
    const usage = /Usage: toddler \[(.*)\]/.exec(result.stderr)?.[1];
    assert.ok(usage, `no usage line in: ${result.stderr}`);
    // Split on `|` outside [..] and <..>; each alternative's words before its first placeholder.
    const alternatives: string[] = [];
    let depth = 0;
    let current = "";
    for (const char of usage) {
      if (char === "[" || char === "<") depth++;
      if (char === "]" || char === ">") depth--;
      if (char === "|" && depth === 0) {
        alternatives.push(current);
        current = "";
      } else current += char;
    }
    alternatives.push(current);
    return alternatives.map((alternative) => {
      const words = alternative.trim().split(/\s+/);
      const placeholder = words.findIndex((w) => /^[<[]/.test(w));
      return placeholder < 0 ? words : words.slice(0, placeholder);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Each `toddler <command>` the README shows as code, up to its first flag, comment or placeholder.
function readmeCommands(): string[][] {
  const { prose, code } = split(readme);
  const lines = [
    ...[...prose.matchAll(/`([^`]*)`/g)].map((m) => m[1]!),
    ...code,
  ];
  const commands: string[][] = [];
  for (const line of lines) {
    const words = line.trim().split(/\s+/);
    if (words[0] !== "toddler") continue;
    const end = words.findIndex((w, i) => i > 0 && /^[-#<[&|;]/.test(w));
    commands.push(words.slice(1, end < 0 ? undefined : end));
  }
  return commands.filter((words) => words.length > 0);
}

test("every toddler command the README shows is one the CLI accepts", () => {
  const known = usageAlternatives();
  const commands = readmeCommands();
  assert.ok(commands.length > 0, "the README shows toddler commands");
  const unknown = commands.filter(
    (words) =>
      !known.some((prefix) => prefix.every((word, i) => words[i] === word)),
  );
  assert.deepEqual(
    unknown.map((words) => `toddler ${words.join(" ")}`),
    [],
  );
});
