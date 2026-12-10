import {
  readFile,
  readdir,
  mkdtemp,
  writeFile,
  rm,
  lstat,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Issue } from "./policy.ts";
import { command, type Command } from "./process.ts";

// A close the host refuses: the issue file is not a real file inside the repository.
export class CloseRefused extends Error {}
export interface Spec {
  id: number;
  title: string;
  body: string;
  issues: { number: number; title: string; state: "open" | "closed" }[];
}
export interface Tracker {
  issues(): Promise<Issue[]>;
  blocked(issue: Issue, done?: (number: number) => boolean): Promise<boolean>;
  comments(issue: Issue): Promise<string[]>;
  spec(id: number): Promise<Spec>;
  requestReference(issue: Issue): { ref: string; closes: string };
  // The branch toddler works this issue on.
  branch(number: number): string;
  // The SHA to deliver for reviewedSha: a host commit that closes the issue, or undefined when the request's merge closes it.
  // Throws CloseRefused when the issue file is not a real file in the repository.
  close(number: number, reviewedSha: string): Promise<string | undefined>;
}
// A problem in the local issue files: no retry fixes it.
export class LocalInputError extends Error {
  constructor(cause: unknown) {
    super((cause as Error).message, { cause });
  }
}
export class FilesTracker implements Tracker {
  private open = new Map<number, ReturnType<typeof localIssue>>();
  private root: string;
  private git: Command;
  constructor(root: string, git: Command = command) {
    this.root = root;
    this.git = git;
  }
  async issues(): Promise<Issue[]> {
    try {
      return await this.read();
    } catch (error) {
      throw new LocalInputError(error);
    }
  }
  private async read(): Promise<Issue[]> {
    const prefix = ".sandcastle/specs/";
    let files = existsSync(join(this.root, prefix))
      ? await readdir(join(this.root, prefix), { recursive: true })
      : [];
    files = files.filter((file) => /^[^/]+\/issues\/[^/]+\.md$/.test(file));
    const parsed = await Promise.all(
      files.map(async (file) =>
        localIssue(file, await readFile(join(this.root, prefix, file), "utf8")),
      ),
    );
    const seen = new Set<number>();
    for (const issue of parsed) {
      if (seen.has(issue.number))
        throw new Error(
          `.sandcastle/specs: more than one file for issue ${issue.number}`,
        );
      seen.add(issue.number);
    }
    this.open = new Map(
      parsed
        .filter((issue) => !issue.closed)
        .map((issue) => [issue.number, issue]),
    );
    return [...this.open.values()]
      .sort((a, b) => a.number - b.number)
      .map(({ number, title, body, labels }) => ({
        number,
        title,
        body,
        labels,
      }));
  }
  async blocked(
    issue: Issue,
    done: (number: number) => boolean = () => false,
  ): Promise<boolean> {
    return (
      this.open
        .get(issue.number)
        ?.blockedBy.some((number) => this.open.has(number) && !done(number)) ??
      false
    );
  }
  async comments(_issue: Issue): Promise<string[]> {
    return [];
  }
  async spec(id: number): Promise<Spec> {
    const prefix = join(this.root, ".sandcastle/specs");
    const folders = (await readdir(prefix)).filter((name) =>
      name.startsWith(`${id}-`),
    );
    if (folders.length !== 1)
      throw new Error(`Expected one folder for spec ${id}`);
    const folder = folders[0];
    const body = await readFile(join(prefix, folder, "spec.md"), "utf8");
    const dir = join(prefix, folder, "issues");
    const files = existsSync(dir) ? await readdir(dir) : [];
    const issues = await Promise.all(
      files
        .filter((file) => file.endsWith(".md"))
        .map(async (file) => {
          const issue = localIssue(
            `${folder}/issues/${file}`,
            await readFile(join(dir, file), "utf8"),
          );
          return {
            number: issue.number,
            title: issue.title,
            state: issue.closed ? ("closed" as const) : ("open" as const),
          };
        }),
    );
    return {
      id,
      title:
        /^#\s+(.+)\s*$/m.exec(body)?.[1].trim() ??
        folder.slice(String(id).length + 1).replace(/-/g, " "),
      body,
      issues,
    };
  }
  requestReference(issue: Issue) {
    return { ref: `local issue ${issue.number}`, closes: "" };
  }
  branch(number: number) {
    return `toddler/local-${number}`;
  }
  // The host's commit on reviewedSha that sets the issue file to closed, in a throwaway worktree; undefined when it already is.
  async close(number: number, reviewedSha: string) {
    const directory = await mkdtemp(join(tmpdir(), "toddler-close-"));
    try {
      await this.git(
        "git",
        ["worktree", "add", "--detach", directory, reviewedSha],
        {
          cwd: this.root,
        },
      );
      const closing = await closeIssueFile(directory, number).catch((error) => {
        if ((error as NodeJS.ErrnoException)?.code === "ENOSPC") throw error;
        throw error instanceof CloseRefused
          ? error
          : new CloseRefused((error as Error).message);
      });
      if (!closing) return;
      await this.git(
        "git",
        ["commit", "--no-verify", "-qam", `Close local issue ${number}`],
        { cwd: directory },
      );
      return await this.git("git", ["rev-parse", "HEAD"], { cwd: directory });
    } finally {
      await this.git("git", ["worktree", "remove", "--force", directory], {
        cwd: this.root,
      });
      await rm(directory, { recursive: true, force: true });
    }
  }
}
// Sets `status: closed` in issue `number`'s file under root; false when it is already closed or has no file.
// root is agent-written: throws unless every path component is a real directory and the file a regular file.
async function closeIssueFile(root: string, number: number): Promise<boolean> {
  const prefix = join(root, ".sandcastle/specs");
  const files = existsSync(prefix)
    ? await readdir(prefix, { recursive: true })
    : [];
  for (const file of files.filter(
    (file) =>
      Number(/^\d+-[^/]+\/issues\/(\d+)[^/]*\.md$/.exec(file)?.[1]) === number,
  )) {
    const parts = [".sandcastle", "specs", ...file.split("/")];
    for (let i = 1; i <= parts.length; i++) {
      const stat = await lstat(join(root, ...parts.slice(0, i)));
      if (i === parts.length ? !stat.isFile() : !stat.isDirectory())
        throw new CloseRefused(
          `.sandcastle/specs/${file}: not a regular file inside the repository`,
        );
    }
    const text = await readFile(join(prefix, file), "utf8");
    const issue = localIssue(file, text);
    if (issue.number !== number) continue;
    if (issue.closed) return false;
    const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
    const start = text.indexOf("\n") + 1;
    await writeFile(
      join(prefix, file),
      !front
        ? `---\nstatus: closed\n---\n${text}`
        : text.slice(0, start) +
            (/^\s*status:/m.test(front[1])
              ? front[1].replace(/^\s*status:.*$/gm, "status: closed")
              : `${front[1]}\nstatus: closed`) +
            text.slice(start + front[1].length),
    );
    return true;
  }
  return false;
}
// .sandcastle/specs/<spec-number>-<slug>/issues/<number>-<slug>.md (next to that spec's spec.md), with optional "key: value" frontmatter
// (title, labels: [a, b], blocked_by: [1, 2], status: closed). Issue numbers are unique across specs.
function localIssue(
  file: string,
  text: string,
): Issue & { blockedBy: number[]; closed: boolean; file: string } {
  const number = Number(/^\d+-[^/]+\/issues\/(\d+)[^/]*\.md$/.exec(file)?.[1]);
  if (!number)
    throw new Error(
      `.sandcastle/specs/${file}: path must be <spec-number>-<slug>/issues/<issue-number>-<slug>.md, e.g. 1-auth/issues/3-fix-login.md`,
    );
  const name = file.slice(file.lastIndexOf("/") + 1);
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const fields: Record<string, string> = {};
  for (const line of match?.[1].split(/\r?\n/) ?? []) {
    const pair = /^(\w+):\s*(.*)$/.exec(line.trim());
    if (pair) fields[pair[1]] = pair[2];
  }
  const list = (value = "") =>
    value
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  const blockedBy = list(fields.blocked_by).map(Number);
  if (blockedBy.some((value) => !Number.isInteger(value)))
    throw new Error(
      `.sandcastle/specs/${file}: blocked_by must list issue numbers`,
    );
  return {
    number,
    title:
      fields.title ||
      name.replace(/^\d+-?|\.md$/g, "").replace(/-/g, " ") ||
      `Issue ${number}`,
    body: match ? text.slice(match[0].length) : text,
    labels: list(fields.labels),
    blockedBy,
    closed: fields.status?.toLowerCase() === "closed",
    file,
  };
}
