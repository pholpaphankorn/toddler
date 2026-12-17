// Owns the local-files tracker: reading, blocking and closing issue files; leaves the Tracker contract to index.ts.
import {
  readFile,
  readdir,
  mkdtemp,
  writeFile,
  rm,
  lstat,
  mkdir,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readKey,
  findingKey,
  findingNotes,
  decisionText,
  followUpMarker,
  readFollowUp,
  followUpText,
  DECISION_MARKER,
  type KnownIssue,
} from "../findings/index.ts";
import { type Issue } from "../issues/index.ts";
import { command, type Command } from "../process.ts";
import {
  CloseRefused,
  LocalInputError,
  type AdultHistory,
  type Finding,
  type PlanChange,
  checkChanges,
  withFrontmatter,
  type WrittenFinding,
  type Spec,
  type Tracker,
} from "./index.ts";
export class FilesTracker implements Tracker {
  private open = new Map<number, ReturnType<typeof localIssue>>();
  private specOf = new Map<number, number | undefined>();
  private root: string;
  private git: Command;
  private ref?: string;
  private issueLabel: string;
  private adultLabel: string;
  constructor(
    root: string,
    git: Command = command,
    issueLabel: string = "toddler",
    adultLabel: string = "adult",
  ) {
    this.root = root;
    this.git = git;
    this.issueLabel = issueLabel;
    this.adultLabel = adultLabel;
  }
  // Drops a finding's holding branch after its commit was written on a base that moved, so the number is free again.
  async discardFinding(branch: string): Promise<void> {
    await this.markFindingPending(branch, false);
    await this.git("git", ["update-ref", "-d", `refs/heads/${branch}`], {
      cwd: this.root,
    });
  }
  async markFindingPending(branch: string, pending: boolean): Promise<void> {
    const ref = `refs/toddler/pending/${branch.replace(/^toddler\//, "")}`;
    const args = pending
      ? ["update-ref", ref, `refs/heads/${branch}`]
      : ["update-ref", "-d", ref];
    await this.git("git", args, { cwd: this.root });
  }
  // The host's commit on `base` that adds `finding` as an issue file in the role's findings spec (created on the role's
  // first finding), numbered one above the highest issue number in use on `base` or in a pending finding branch.
  // The commit is held by the branch `toddler/finding-<number>`, created only if absent: git's own ref lock is the
  // cross-process lock, so two writers never keep the same number. The caller lands the branch.
  // The labels are fixed here: `label` (toddler or adult) and the role's `found-by` label, and no other.
  async writeFinding(
    finding: Finding,
    role: string,
    label: "toddler" | "adult",
    base: string,
  ): Promise<WrittenFinding> {
    // Only an adult decision issue carries a decision.
    if (label !== "adult") finding = { ...finding, decision: undefined };
    if (finding.fingerprint) {
      const refs = (
        await this.git(
          "git",
          ["for-each-ref", "--format=%(refname:short)", "refs/toddler/pending"],
          { cwd: this.root },
        )
      )
        .split("\n")
        .filter(Boolean);
      for (const ref of refs) {
        const number = Number(/finding-(\d+)$/.exec(ref)?.[1]);
        const tree = await this.git(
          "git",
          ["ls-tree", "-r", "--name-only", ref, "--", ".sandcastle/specs"],
          { cwd: this.root },
        );
        // A decision and its follow-up share the branch, named by the follow-up's number.
        const paths = tree.split("\n");
        const at = (n: number) =>
          paths.find((p) => new RegExp(`/issues/${n}-[^/]+\\.md$`).test(p));
        let file = at(number);
        if (!file) continue;
        let body = await this.git("git", ["show", `${ref}:${file}`], {
          cwd: this.root,
        });
        const decision = readFollowUp(body);
        if (decision !== undefined) {
          file = at(decision);
          if (!file) continue;
          body = await this.git("git", ["show", `${ref}:${file}`], {
            cwd: this.root,
          });
        }
        if (readKey(body) === findingKey(finding.fingerprint)) {
          const branch = `toddler/finding-${number}`;
          const sha = await this.git("git", ["rev-parse", ref], {
            cwd: this.root,
          });
          return { number, file, branch, sha };
        }
      }
    }
    for (let attempt = 0; attempt < 50; attempt++) {
      const pending = (
        await this.git(
          "git",
          ["for-each-ref", "--format=%(refname:short)", "refs/heads/toddler"],
          { cwd: this.root },
        )
      )
        .split("\n")
        .map((name) => Number(/finding-(\d+)$/.exec(name)?.[1] ?? 0));
      const written = await this.commitFinding(
        finding,
        role,
        [
          label === "adult" ? this.adultLabel : this.issueLabel,
          `found-by-${role}`,
        ],
        base,
        Math.max(0, ...pending),
      );
      const branch = `toddler/finding-${written.number}`;
      try {
        await this.git(
          "git",
          ["update-ref", `refs/heads/${branch}`, written.sha, ""],
          { cwd: this.root },
        );
        return { ...written, branch };
      } catch {
        // Another writer took the number first: number again.
      }
    }
    throw new Error("Could not claim a finding number");
  }
  private async commitFinding(
    finding: Finding,
    role: string,
    labels: string[],
    base: string,
    floor: number,
  ): Promise<Omit<WrittenFinding, "branch">> {
    const directory = await mkdtemp(join(tmpdir(), "toddler-finding-"));
    try {
      await this.git("git", ["worktree", "add", "--detach", directory, base], {
        cwd: this.root,
      });
      const specs = join(directory, ".sandcastle/specs");
      const all = existsSync(specs)
        ? await readdir(specs, { recursive: true })
        : [];
      const number =
        Math.max(
          floor,
          ...all.map((file) =>
            Number(/^\d+-[^/]+\/issues\/(\d+)/.exec(file)?.[1] ?? 0),
          ),
        ) + 1;
      const title = role[0].toUpperCase() + role.slice(1);
      const slug = `${role}-findings`;
      const names = [...new Set(all.map((file) => file.split("/")[0]))];
      let folder = names.find((name) => name.replace(/^\d+-/, "") === slug);
      if (!folder) {
        const next =
          Math.max(
            0,
            ...names.map((name) => Number(/^(\d+)-/.exec(name)?.[1] ?? 0)),
          ) + 1;
        folder = `${next}-${slug}`;
        await mkdir(join(specs, folder), { recursive: true });
        await writeFile(
          join(specs, folder, "spec.md"),
          `# ${title} findings\n\nIssues the ${role} role found, written by toddler's host.\n`,
        );
      }
      const file = `${folder}/issues/${number}-${
        finding.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 50) || "finding"
      }.md`;
      await mkdir(join(specs, folder, "issues"), { recursive: true });
      await writeFile(
        join(specs, file),
        [
          `---\ntitle: ${JSON.stringify(finding.title.replace(/\s+/g, " "))}\nlabels: [${labels.join(", ")}]\nblocked_by: [${(finding.decision ? [] : (finding.blockedBy ?? [])).join(", ")}]\nparent: ${Number(folder.split("-")[0])}\nstatus: open\n---`,
          `## Parent\n\n[${title} findings](../spec.md)`,
          `## What to build\n\n${finding.decision ? `${DECISION_MARKER}\n\n` : ""}### Steps to reproduce\n\n${finding.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}\n\n### Expected\n\n${finding.expected}\n\n### Actual\n\n${finding.actual}`,
          ...(finding.decision ? [decisionText(finding.decision)] : []),
          `## Acceptance criteria\n\n${finding.acceptance.map((a) => `- [ ] ${a}`).join("\n")}`,
          [...findingNotes(finding), ""].join("\n"),
        ].join("\n\n"),
      );
      // The follow-up (toddler) is blocked by the decision and written in the same commit.
      let last = number;
      if (finding.decision) {
        last = number + 1;
        const follow = `Build: ${finding.title}`.replace(/\s+/g, " ");
        await writeFile(
          join(
            specs,
            `${folder}/issues/${last}-${
              follow
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "")
                .slice(0, 50) || "follow-up"
            }.md`,
          ),
          [
            `---\ntitle: ${JSON.stringify(follow)}\nlabels: [${this.issueLabel}, found-by-${role}]\nblocked_by: [${[number, ...(finding.blockedBy ?? [])].join(", ")}]\nparent: ${Number(folder.split("-")[0])}\nstatus: open\n---`,
            `## Parent\n\n[${title} findings](../spec.md)`,
            `${followUpText(`issue ${number}`)}\n\n${followUpMarker(number)}`,
            `## Acceptance criteria\n\n${finding.acceptance.map((a) => `- [ ] ${a}`).join("\n")}\n`,
          ].join("\n\n"),
        );
      }
      await this.git("git", ["add", "-A", ".sandcastle/specs"], {
        cwd: directory,
      });
      await this.git(
        "git",
        [
          "commit",
          "--no-verify",
          "-qm",
          `Add ${role} finding ${number}: ${finding.title}`,
        ],
        { cwd: directory },
      );
      // The branch is named by the highest number, so the next writer numbers above both issues.
      return {
        number: last,
        file: `.sandcastle/specs/${file}`,
        sha: await this.git("git", ["rev-parse", "HEAD"], { cwd: directory }),
      };
    } finally {
      await this.git("git", ["worktree", "remove", "--force", directory], {
        cwd: this.root,
      });
      await rm(directory, { recursive: true, force: true });
    }
  }
  readFrom(ref: string) {
    this.ref = ref;
  }
  // Issue and spec files as [path under .sandcastle/specs/, its text]: from the ref when set, else the working tree.
  private async files(): Promise<[string, () => Promise<string>][]> {
    const prefix = ".sandcastle/specs/";
    const ref = this.ref;
    if (ref) {
      const tree = await this.git(
        "git",
        ["ls-tree", "-r", "-z", ref, "--", prefix],
        { cwd: this.root },
      );
      return tree.split("\0").flatMap((entry) => {
        const path = /^100(?:644|755) blob \w+\t(.*)$/s.exec(entry)?.[1];
        return path?.startsWith(prefix)
          ? [
              [
                path.slice(prefix.length),
                () =>
                  this.git("git", ["show", `${ref}:${path}`], {
                    cwd: this.root,
                  }),
              ] as [string, () => Promise<string>],
            ]
          : [];
      });
    }
    const files = existsSync(join(this.root, prefix))
      ? await readdir(join(this.root, prefix), { recursive: true })
      : [];
    return files.map((file) => [
      file,
      () => readFile(join(this.root, prefix, file), "utf8"),
    ]);
  }
  async issues(): Promise<Issue[]> {
    try {
      return await this.read();
    } catch (error) {
      throw new LocalInputError(error);
    }
  }
  private async read(): Promise<Issue[]> {
    const files = (await this.files()).filter(([file]) =>
      /^[^/]+\/issues\/[^/]+\.md$/.test(file),
    );
    const parsed = await Promise.all(
      files.map(async ([file, text]) => localIssue(file, await text())),
    );
    const seen = new Set<number>();
    for (const issue of parsed) {
      if (seen.has(issue.number))
        throw new Error(
          `.sandcastle/specs: more than one file for issue ${issue.number}`,
        );
      seen.add(issue.number);
    }
    // A decision closed as won't fix closes its follow-up: that issue is no longer picked or waited on.
    const wontfix = new Set(
      parsed
        .filter((issue) => issue.closed && issue.labels.includes("wontfix"))
        .map((issue) => issue.number),
    );
    for (const issue of parsed) {
      const decision = readFollowUp(issue.body);
      if (decision !== undefined && wontfix.has(decision)) issue.closed = true;
    }
    // Closed files keep their spec: a landed issue is closed, and its spec is still wanted.
    this.specOf = new Map(
      parsed.map((issue) => [
        issue.number,
        Number(/^(\d+)-/.exec(issue.file)?.[1]) || undefined,
      ]),
    );
    this.open = new Map(
      parsed
        .filter((issue) => !issue.closed)
        .map((issue) => [issue.number, issue]),
    );
    // Unlabelled open files are drafts: never picked, but still in this.open as blockers.
    return [...this.open.values()]
      .filter((issue) => issue.labels.includes(this.issueLabel))
      .sort((a, b) => a.number - b.number)
      .map(({ number, title, body, labels, priority }) => ({
        number,
        title,
        body,
        labels,
        ...(priority === undefined ? {} : { priority }),
      }));
  }
  // Open issue files without the toddler label: drafts that selection never sees, so the format check can report them.
  async drafts(): Promise<Issue[]> {
    await this.issues();
    return [...this.open.values()]
      .filter((issue) => !issue.labels.includes(this.issueLabel))
      .sort((a, b) => a.number - b.number)
      .map(({ number, title, body, labels }) => ({
        number,
        title,
        body,
        labels,
      }));
  }
  // The host's commit on `base` that applies a format-only repair, in a throwaway worktree, so the user's checkout is untouched
  // and the repair is read from the base like every other issue: adds labels and blockers to the frontmatter, replaces the body;
  // every other line is kept as it is. Held by the branch `toddler/repair-<number>`; undefined when nothing changes.
  async writeRepair(
    number: number,
    repair: { body?: string; addLabels?: string[]; blockedBy?: number[] },
    base: string,
  ): Promise<{ branch: string; sha: string } | undefined> {
    const directory = await mkdtemp(join(tmpdir(), "toddler-repair-"));
    try {
      await this.git("git", ["worktree", "add", "--detach", directory, base], {
        cwd: this.root,
      });
      const specs = join(directory, ".sandcastle/specs");
      const names = existsSync(specs)
        ? await readdir(specs, { recursive: true })
        : [];
      const file = names.find(
        (n) =>
          Number(/^\d+-[^/]+\/issues\/(\d+)[^/]*\.md$/.exec(n)?.[1]) === number,
      );
      if (!file) throw new Error(`no issue file for issue ${number}`);
      const path = join(specs, file);
      const text = await readFile(path, "utf8");
      const found = localIssue(file, text);
      if (found.closed) throw new Error(`issue ${number} is closed`);
      const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
      const lines = front ? front[1].split(/\r?\n/) : [];
      const setList = (key: string, items: (string | number)[]) => {
        const line = `${key}: [${items.join(", ")}]`;
        const at = lines.findIndex((l) => new RegExp(`^\\s*${key}:`).test(l));
        if (at >= 0) lines[at] = line;
        else lines.push(line);
      };
      const labels = [
        ...new Set([...found.labels, ...(repair.addLabels ?? [])]),
      ];
      if (labels.length > found.labels.length) setList("labels", labels);
      const blockers = [
        ...new Set([...found.blockedBy, ...(repair.blockedBy ?? [])]),
      ];
      if (blockers.length > found.blockedBy.length)
        setList("blocked_by", blockers);
      const body = repair.body ?? (front ? text.slice(front[0].length) : text);
      const next = lines.length
        ? `---\n${lines.join("\n")}\n---\n${body}`
        : body;
      if (next === text) return undefined;
      await writeFile(path, next);
      await this.git("git", ["add", "-A", ".sandcastle/specs"], {
        cwd: directory,
      });
      await this.git(
        "git",
        [
          "commit",
          "--no-verify",
          "-qm",
          `Repair format of local issue ${number}`,
        ],
        { cwd: directory },
      );
      const sha = await this.git("git", ["rev-parse", "HEAD"], {
        cwd: directory,
      });
      const branch = `toddler/repair-${number}`;
      await this.git("git", ["update-ref", `refs/heads/${branch}`, sha], {
        cwd: this.root,
      });
      return { branch, sha };
    } finally {
      await this.git("git", ["worktree", "remove", "--force", directory], {
        cwd: this.root,
      });
      await rm(directory, { recursive: true, force: true });
    }
  }
  // The host's commit on `base` that sets `priority` and `blocked_by` frontmatter in open issue files and nothing else.
  // Issues are checked against `base`, the ref the run reads, and the set is rewritten in memory before any write; the
  // working checkout is never touched. The commit is held by `toddler/plan-<sha>`; the caller lands the branch.
  async writePlan(
    changes: PlanChange[],
    base: string,
  ): Promise<{ branch: string; sha: string; issue: number }> {
    const directory = await mkdtemp(join(tmpdir(), "toddler-plan-"));
    try {
      await this.git("git", ["worktree", "add", "--detach", directory, base], {
        cwd: this.root,
      });
      return await this.commitPlan(changes, directory);
    } finally {
      await this.git("git", ["worktree", "remove", "--force", directory], {
        cwd: this.root,
      });
      await rm(directory, { recursive: true, force: true });
    }
  }
  private async commitPlan(
    changes: PlanChange[],
    directory: string,
  ): Promise<{ branch: string; sha: string; issue: number }> {
    const dir = join(directory, ".sandcastle/specs");
    const names = existsSync(dir)
      ? await readdir(dir, { recursive: true })
      : [];
    const found = new Map<
      number,
      { path: string; text: string; closed: boolean }
    >();
    for (const name of names) {
      if (!/^[^/]+\/issues\/[^/]+\.md$/.test(name)) continue;
      const path = join(dir, name);
      const text = await readFile(path, "utf8");
      const issue = localIssue(name, text);
      found.set(issue.number, { path, text, closed: issue.closed });
    }
    // Only an issue being changed must be open; a blocker may be closed.
    checkChanges(
      changes,
      (n) =>
        found.has(n) &&
        (!changes.some((c) => c.issue === n) || !found.get(n)!.closed),
    );
    const writes = changes.map((c) => {
      const file = found.get(c.issue)!;
      let text = file.text;
      if (c.dependencies)
        text = withFrontmatter(
          text,
          "blocked_by",
          `[${[...new Set(c.dependencies)].join(", ")}]`,
        );
      if (c.priority !== undefined)
        text = withFrontmatter(text, "priority", String(c.priority));
      return [file.path, text] as const;
    });
    for (const [path, text] of writes) await writeFile(path, text);
    await this.git("git", ["add", "-A", ".sandcastle/specs"], {
      cwd: directory,
    });
    await this.git(
      "git",
      ["commit", "--no-verify", "-qm", "Apply approved planning changes"],
      { cwd: directory },
    );
    const sha = await this.git("git", ["rev-parse", "HEAD"], {
      cwd: directory,
    });
    const branch = `toddler/plan-${sha.slice(0, 12)}`;
    await this.git("git", ["update-ref", `refs/heads/${branch}`, sha], {
      cwd: this.root,
    });
    return { branch, sha, issue: changes[0].issue };
  }
  async knownIssues(): Promise<KnownIssue[]> {
    const head = this.ref ?? "HEAD";
    const files = (await this.files()).filter(([file]) =>
      /^[^/]+\/issues\/[^/]+\.md$/.test(file),
    );
    const branches = (
      await this.git(
        "git",
        ["for-each-ref", "--format=%(refname)", "refs/heads/toddler"],
        { cwd: this.root },
      )
    )
      .split("\n")
      .filter((ref) => /^refs\/heads\/toddler\/finding-\d+$/.test(ref));
    for (const branch of branches) {
      const number = /finding-(\d+)$/.exec(branch)?.[1];
      if (!number) continue;
      const pending = await this.git(
        "git",
        [
          "show-ref",
          "--verify",
          "--quiet",
          `refs/toddler/pending/finding-${number}`,
        ],
        { cwd: this.root },
      ).then(
        () => true,
        () => false,
      );
      if (pending) continue;
      const landed = await this.git(
        "git",
        ["merge-base", "--is-ancestor", branch, head],
        { cwd: this.root },
      ).then(
        () => true,
        () => false,
      );
      if (landed) continue;
      const tree = await this.git(
        "git",
        ["ls-tree", "-r", "--name-only", branch, "--", ".sandcastle/specs"],
        { cwd: this.root },
      );
      // The branch is named by its highest number: a decision's follow-up sits one above the decision.
      const names = tree.split("\n");
      const find = (n: number) => {
        const path = names.find((name) =>
          new RegExp(`/issues/${n}-[^/]+\\.md$`).test(name),
        );
        return path
          ? ([
              path.slice(".sandcastle/specs/".length),
              () =>
                this.git("git", ["show", `${branch}:${path}`], {
                  cwd: this.root,
                }),
            ] as [string, () => Promise<string>])
          : undefined;
      };
      const entry = find(Number(number));
      if (!entry) continue;
      files.push(entry);
      const decision = readFollowUp(await entry[1]());
      const decided = decision === undefined ? undefined : find(decision);
      if (decided) files.push(decided);
    }
    return Promise.all(
      files.map(async ([file, text]) => {
        const issue = localIssue(file, await text());
        const known: KnownIssue = {
          number: issue.number,
          title: issue.title,
          state: issue.closed ? "closed" : "open",
          labels: issue.labels,
          key: readKey(issue.body),
        };
        if (issue.closed) {
          known.wontfix = issue.labels.includes("wontfix");
          // The file's last commit is when it was closed.
          const when = await this.git(
            "git",
            [
              "log",
              "-1",
              "--format=%ct",
              head,
              "--",
              `.sandcastle/specs/${file}`,
            ],
            { cwd: this.root },
          ).catch(() => "");
          if (Number(when)) known.closedAt = Number(when) * 1000;
        }
        return known;
      }),
    );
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
  lineage(issue: Issue) {
    const found = this.open.get(issue.number);
    return {
      spec: this.specOf.get(issue.number),
      blockers: found?.blockedBy ?? [],
    };
  }
  async adultHistory(
    label: string,
    recorded: (number: number) => ReadonlySet<string> = () => new Set(),
  ): Promise<AdultHistory[]> {
    const found: AdultHistory[] = [];
    const head = this.ref ?? "HEAD";
    const prefix = ".sandcastle/specs/";
    const git = (args: string[]) =>
      this.git("git", args, { cwd: this.root }).catch(() => "");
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
        await git([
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
            await this.git("git", ["show", `${sha}:${names[0] ?? path}`], {
              cwd: this.root,
            }),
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
    for (const [file, text] of await this.files()) {
      if (!/^[^/]+\/issues\/[^/]+\.md$/.test(file)) continue;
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
      await trace({ number: now.number }, file, `${prefix}${file}`);
    }
    // An issue file deleted from the tree is closed when it went.
    const deletions = records(
      await git([
        "log",
        "--diff-filter=D",
        "--name-only",
        "--format=%x00%H %ct",
        head,
        "--",
        `${prefix}*/issues/*.md`,
      ]),
    );
    const done = new Set<string>();
    for (const [sha, when, names] of deletions)
      for (const path of names) {
        const file = path.slice(prefix.length);
        if (present.has(file) || done.has(path)) continue;
        done.add(path);
        let last;
        try {
          last = localIssue(
            file,
            await this.git("git", ["show", `${sha}^:${path}`], {
              cwd: this.root,
            }),
          );
        } catch {
          continue;
        }
        if (!last.labels.includes(label) || recorded(last.number).has("closed"))
          continue;
        await trace({ number: last.number }, file, path, when);
      }
    return found;
  }
  async comments(_issue: Issue): Promise<string[]> {
    return [];
  }
  async spec(id: number): Promise<Spec> {
    const all = await this.files();
    const folders = [
      ...new Set(
        all
          .map(([file]) => file.split("/")[0])
          .filter((name) => name.startsWith(`${id}-`)),
      ),
    ];
    if (folders.length !== 1)
      throw new Error(`Expected one folder for spec ${id}`);
    const folder = folders[0];
    const spec = all.find(([file]) => file === `${folder}/spec.md`);
    if (!spec) throw new Error(`Spec ${id} has no spec.md`);
    const body = await spec[1]();
    const issues = await Promise.all(
      all
        .filter(
          ([file]) =>
            file.startsWith(`${folder}/issues/`) &&
            file.endsWith(".md") &&
            !file.slice(folder.length + 8).includes("/"),
        )
        .map(async ([file, text]) => {
          const issue = localIssue(file, await text());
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
export function localIssue(
  file: string,
  text: string,
): Issue & {
  blockedBy: number[];
  closed: boolean;
  file: string;
  assignee?: string;
} {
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
  // A quoted value is JSON, so a title with `: `, `#` or a leading `[` reads back as written.
  if (fields.title?.startsWith('"'))
    try {
      fields.title = JSON.parse(fields.title);
    } catch {
      // Not valid JSON: keep it as written.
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
    assignee: fields.assignee || undefined,
    priority: /^\d+$/.test(fields.priority ?? "")
      ? Number(fields.priority)
      : undefined,
    file,
  };
}
