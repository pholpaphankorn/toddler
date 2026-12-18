// Owns reading adult issues' history from git: when each opened, was first assigned and closed, by following each issue file's commits. Leaves the timing records to the timing modules.
import type { AdultHistory } from "../index.ts";
import { gitIn } from "./commit.ts";
import { localIssue } from "./issue-file.ts";
import { ISSUE_FILE, SPECS, specFiles, type SpecsAt } from "./source.ts";

// Adult issues of `label` with their git times. `recorded` says which events the timing history already holds for an
// issue: one recorded as closed is not read again.
export async function adultHistory(
  at: SpecsAt,
  label: string,
  recorded: (number: number) => ReadonlySet<string> = () => new Set(),
): Promise<AdultHistory[]> {
  const found: AdultHistory[] = [];
  const { root, git } = at;
  const run = gitIn(git, root);
  const head = at.ref ?? "HEAD";
  const git0 = (args: string[]) => run(...args).catch(() => "");
  // `git log --name-only` records as [sha, epoch ms, names].
  const records = (out: string) =>
    out
      .split("\0")
      .filter(Boolean)
      .map((record): [string, number, string[]] => {
        const [header, ...names] = record.split("\n");
        const [sha, seconds] = header.split(" ");
        return [sha, Number(seconds) * 1000, names.filter(Boolean)];
      });
  const trace = async (
    entry: AdultHistory,
    file: string,
    path: string,
    deleted?: number,
  ) => {
    // --follow: a rename is not the issue's opening.
    const touches = records(
      await git0([
        "log",
        "--follow",
        "--name-only",
        "--format=%x00%H %ct",
        head,
        "--",
        path,
      ]),
    );
    // --follow does not combine with --reverse.
    for (const [sha, when, names] of touches.reverse()) {
      entry.opened ??= when;
      try {
        const then = localIssue(
          file,
          await run("show", `${sha}:${names[0] ?? path}`),
        );
        if (then.assignee) entry.assigned ??= when;
        if (then.closed) entry.closed ??= when;
      } catch {
        /* A commit where the file is gone or unreadable says nothing. */
      }
    }
    if (deleted !== undefined) entry.closed ??= deleted;
    found.push(entry);
  };
  const present = new Set<string>();
  for (const [file, text] of await specFiles(at)) {
    if (!ISSUE_FILE.test(file)) continue;
    present.add(file);
    let now;
    try {
      now = localIssue(file, await text());
    } catch {
      continue;
    }
    if (!now.labels.includes(label)) continue;
    // Closed and recorded: nothing more to learn, so no git calls.
    if (recorded(now.number).has("closed")) continue;
    await trace({ number: now.number }, file, `${SPECS}${file}`);
  }
  // An issue file deleted from the tree is closed when it went.
  const deletions = records(
    await git0([
      "log",
      "--diff-filter=D",
      "--name-only",
      "--format=%x00%H %ct",
      head,
      "--",
      `${SPECS}*/issues/*.md`,
    ]),
  );
  const done = new Set<string>();
  for (const [sha, when, names] of deletions)
    for (const path of names) {
      const file = path.slice(SPECS.length);
      if (present.has(file) || done.has(path)) continue;
      done.add(path);
      let last;
      try {
        last = localIssue(file, await run("show", `${sha}^:${path}`));
      } catch {
        continue;
      }
      if (!last.labels.includes(label) || recorded(last.number).has("closed"))
        continue;
      await trace({ number: last.number }, file, path, when);
    }
  return found;
}
