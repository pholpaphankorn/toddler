// Owns writing and committing the planning kit; leaves the block text to block.ts and the templates to templates.ts.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "../../domain/config/index.ts";
import { end, spliceBlock, start } from "./block.ts";
import { templates } from "./templates.ts";

/** Every kit file's wanted content, given how to read the current one (null: missing). */
function kitFiles(config: Config, read: (path: string) => string | null) {
  const { spec, issue } = templates(config);
  const files = new Map([
    [".sandcastle/templates/spec.md", spec],
    [".sandcastle/templates/issue.md", issue],
  ]);
  const agents = read("AGENTS.md");
  const claude = read("CLAUDE.md");
  if (agents === null && claude === null) {
    files.set("AGENTS.md", spliceBlock("AGENTS.md", ""));
    files.set("CLAUDE.md", "@AGENTS.md\n");
    return files;
  }
  if (agents !== null) files.set("AGENTS.md", spliceBlock("AGENTS.md", agents));
  // A CLAUDE.md importing AGENTS.md gets the block from there; it stays a kit file, unchanged.
  if (claude !== null)
    files.set(
      "CLAUDE.md",
      agents !== null &&
        /^@AGENTS\.md$/m.test(claude) &&
        !claude.includes(start) &&
        !claude.includes(end)
        ? claude
        : spliceBlock("CLAUDE.md", claude),
    );
  return files;
}

const message = "toddler: set up planning kit";

/** Writes the planning kit files that differ and commits the kit paths git reports changed. Returns the output lines. */
export function writeKit(root: string, config: Config): string[] {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const working = (path: string) =>
    existsSync(join(root, path))
      ? readFileSync(join(root, path), "utf8")
      : null;
  const wanted = kitFiles(config, working); // throws on bad markers, before anything is written
  const changed = () =>
    git(
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--",
      ...wanted.keys(),
    )
      .split("\n")
      .filter(Boolean)
      .map((line) => line.slice(3));
  let fromHead: Map<string, string> | undefined;
  try {
    fromHead = kitFiles(config, (path) => {
      try {
        return git("show", `HEAD:${path}`);
      } catch {
        return null;
      }
    });
  } catch {
    /* HEAD's markers are bad, so every changed kit file is the user's. */
  }
  // A changed kit file is ours (an interrupted run) only if it is exactly what setup writes over HEAD.
  const theirs = changed().filter(
    (path) => working(path) !== fromHead?.get(path),
  );
  const lines: string[] = [];
  for (const [path, text] of wanted) {
    if (working(path) === text) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    lines.push(`kit: wrote ${path}`);
  }
  for (const path of theirs)
    lines.push(`${path}: has your uncommitted edits, commit it yourself`);
  const commit = changed().filter((path) => !theirs.includes(path));
  if (!commit.length) {
    if (!lines.length) lines.push("kit: up to date");
    return lines;
  }
  lines.push(commitOnly(root, commit, message, "kit"));
  return lines;
}

/** Commits exactly these paths on the current branch, leaving other staged changes staged. Returns the output line. */
export function commitOnly(
  root: string,
  paths: string[],
  message: string,
  what: string,
): string {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  try {
    git("symbolic-ref", "-q", "HEAD");
  } catch {
    return `detached HEAD: ${what} written, not committed`;
  }
  git("add", "--", ...paths);
  git("commit", "--only", "-m", message, "--", ...paths);
  return `${what}: committed ${git("rev-parse", "--short", "HEAD").trim()} (${message})`;
}
