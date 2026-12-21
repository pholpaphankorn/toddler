// Owns writing a finding that passed the gate as an issue file on a held branch, the pending marks that keep its number, and dropping the branch once the base holds the finding. Leaves the text to finding-text.ts and the number to number.ts.
import { existsSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  findingKey,
  followUpMarker,
  followUpText,
  readFollowUp,
  readKey,
} from "../../../domain/findings/index.ts";
import type { Command } from "../../../infrastructure/utils/index.ts";
import { findingText } from "../finding-text.ts";
import type { BaseOf, FiledIssue, NewIssue } from "../index.ts";
import { commitSpecs, gitIn, inWorktree } from "./commit.ts";
import { SPECS } from "./source.ts";
import { claimedFloor, highestNumber } from "./number.ts";

// The repository a finding's commits and branches live in.
export interface Repo {
  root: string;
  git: Command;
}
export interface FindingLabels {
  issueLabel: string;
  adultLabel: string;
}

// The slug an issue file name takes from its title, `fallback` when nothing is left.
const slug = (text: string, fallback: string, length = 50) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, length) || fallback;

// The host's commit on `base` that adds `issue` as an issue file in the role's findings spec (created on the role's
// first finding), numbered one above the highest issue number in use on `base` or in a pending finding branch.
// The commit is held by the branch `toddler/finding-<number>`, created only if absent: git's own ref lock is the
// cross-process lock, so two writers never keep the same number. The caller lands the branch.
// The labels are fixed here: `label` (toddler or adult) and the role's `found-by` label, and no other.
export async function writeFinding(
  host: Repo & FindingLabels,
  issue: NewIssue,
  role: string,
  label: "toddler" | "adult",
  base: BaseOf,
): Promise<FiledIssue> {
  // Only an adult decision issue carries a decision.
  if (label !== "adult") issue = { ...issue, decision: undefined };
  if (issue.fingerprint) {
    const held = await pendingFinding(host, issue.fingerprint);
    if (held) return held;
  }
  for (let attempt = 0; attempt < 50; attempt++) {
    const written = await commitFinding(
      host,
      issue,
      role,
      [
        label === "adult" ? host.adultLabel : host.issueLabel,
        `found-by-${role}`,
      ],
      base,
      await claimedFloor(host.git, host.root),
    );
    const branch = `toddler/finding-${written.number}`;
    try {
      await gitIn(host.git, host.root)(
        "update-ref",
        `refs/heads/${branch}`,
        written.sha,
        "",
      );
      return {
        number: written.number,
        landed: { branch, sha: written.sha, file: written.file },
      };
    } catch {
      // Another writer took the number first: number again.
    }
  }
  throw new Error("Could not claim a finding number");
}

// A pending finding with the same fingerprint, returned instead of a second number. A decision and its follow-up share
// the branch, named by the follow-up's number.
async function pendingFinding(
  host: Repo,
  fingerprint: NonNullable<NewIssue["fingerprint"]>,
): Promise<FiledIssue | undefined> {
  const run = gitIn(host.git, host.root);
  const refs = (
    await run(
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/toddler/pending",
    )
  )
    .split("\n")
    .filter(Boolean);
  for (const ref of refs) {
    const number = Number(/finding-(\d+)$/.exec(ref)?.[1]);
    const paths = (
      await run("ls-tree", "-r", "--name-only", ref, "--", SPECS.slice(0, -1))
    ).split("\n");
    const at = (n: number) =>
      paths.find((p) => new RegExp(`/issues/${n}-[^/]+\\.md$`).test(p));
    let file = at(number);
    if (!file) continue;
    let body = await run("show", `${ref}:${file}`);
    const decision = readFollowUp(body);
    if (decision !== undefined) {
      file = at(decision);
      if (!file) continue;
      body = await run("show", `${ref}:${file}`);
    }
    if (readKey(body) === findingKey(fingerprint)) {
      return {
        number,
        landed: {
          branch: `toddler/finding-${number}`,
          sha: await run("rev-parse", ref),
          file,
        },
      };
    }
  }
  return undefined;
}

// Writes the finding's issue file (and a decision's follow-up) in a worktree at `base`, as one commit.
async function commitFinding(
  host: Repo & FindingLabels,
  issue: NewIssue,
  role: string,
  labels: string[],
  base: BaseOf,
  floor: number,
): Promise<{ number: number; file: string; sha: string }> {
  const { ref } = await base();
  return inWorktree(
    host.root,
    host.git,
    ref,
    "toddler-finding-",
    async (directory) => {
      const specs = join(directory, ".sandcastle/specs");
      const all = existsSync(specs)
        ? await readdir(specs, { recursive: true })
        : [];
      const number = highestNumber(all, floor) + 1;
      const title = role[0].toUpperCase() + role.slice(1);
      const names = [...new Set(all.map((file) => file.split("/")[0]))];
      let folder = names.find(
        (name) => name.replace(/^\d+-/, "") === `${role}-findings`,
      );
      if (!folder) {
        const next =
          Math.max(
            0,
            ...names.map((name) => Number(/^(\d+)-/.exec(name)?.[1] ?? 0)),
          ) + 1;
        folder = `${next}-${role}-findings`;
        await mkdir(join(specs, folder), { recursive: true });
        await writeFile(
          join(specs, folder, "spec.md"),
          `# ${title} findings\n\nIssues the ${role} role found, written by toddler's host.\n`,
        );
      }
      const parent = Number(folder.split("-")[0]);
      const file = `${folder}/issues/${number}-${slug(issue.title, "finding")}.md`;
      await mkdir(join(specs, folder, "issues"), { recursive: true });
      await writeFile(
        join(specs, file),
        [
          `---\ntitle: ${JSON.stringify(issue.title.replace(/\s+/g, " "))}\nlabels: [${labels.join(", ")}]\nblocked_by: [${(issue.decision ? [] : (issue.blockedBy ?? [])).join(", ")}]\nparent: ${parent}\nstatus: open\n---`,
          `## Parent\n\n[${title} findings](../spec.md)`,
          findingText(issue, "file"),
        ].join("\n\n"),
      );
      // The follow-up (toddler) is blocked by the decision and written in the same commit.
      let last = number;
      if (issue.decision) {
        last = number + 1;
        const follow = `Build: ${issue.title}`.replace(/\s+/g, " ");
        await writeFile(
          join(
            specs,
            `${folder}/issues/${last}-${slug(follow, "follow-up")}.md`,
          ),
          [
            `---\ntitle: ${JSON.stringify(follow)}\nlabels: [${host.issueLabel}, found-by-${role}]\nblocked_by: [${[number, ...(issue.blockedBy ?? [])].join(", ")}]\nparent: ${parent}\nstatus: open\n---`,
            `## Parent\n\n[${title} findings](../spec.md)`,
            `${followUpText(`issue ${number}`)}\n\n${followUpMarker(number)}`,
            `## Acceptance criteria\n\n${issue.acceptance.map((a) => `- [ ] ${a}`).join("\n")}\n`,
          ].join("\n\n"),
        );
      }
      return {
        // The branch is named by the highest number, so the next writer numbers above both issues.
        number: last,
        file: `${SPECS}${file}`,
        sha: await commitSpecs(
          host.git,
          directory,
          `Add ${role} finding ${number}: ${issue.title}`,
        ),
      };
    },
  );
}

// Drops a written finding's pending mark, or sets it, so its branch is kept until it lands.
export async function markPending(
  host: Repo,
  branch: string,
  pending: boolean,
): Promise<void> {
  const ref = `refs/toddler/pending/${branch.replace(/^toddler\//, "")}`;
  await gitIn(
    host.git,
    host.root,
  )(
    ...(pending
      ? ["update-ref", ref, `refs/heads/${branch}`]
      : ["update-ref", "-d", ref]),
  );
}

// Each finding's holding branch, its number and the commit it holds, read in one call: a branch deleted after this
// read is still read through its commit.
export async function findingBranches(
  host: Repo,
): Promise<{ branch: string; number: number; sha: string }[]> {
  const listing = await gitIn(host.git, host.root)(
    "for-each-ref",
    "--format=%(refname) %(objectname)",
    "refs/heads/toddler/",
  );
  return listing.split("\n").flatMap((line) => {
    const [, branch, number, sha] =
      /^refs\/heads\/(toddler\/finding-(\d+)) ([0-9a-f]+)$/.exec(line) ?? [];
    return branch && sha ? [{ branch, number: Number(number), sha }] : [];
  });
}

// Whether a finding is marked pending: its delivery failed, and a retry delivers this same commit.
export function isPending(host: Repo, number: number): Promise<boolean> {
  return gitIn(host.git, host.root)(
    "show-ref",
    "--verify",
    "--quiet",
    `refs/toddler/pending/finding-${number}`,
  ).then(
    () => true,
    () => false,
  );
}

function inHistory(host: Repo, sha: string, ref: string): Promise<boolean> {
  return gitIn(host.git, host.root)(
    "merge-base",
    "--is-ancestor",
    sha,
    ref,
  ).then(
    () => true,
    () => false,
  );
}

// Whether the finding a branch holds has landed on `ref`. A push, a merge commit or a fast-forward puts the finding's
// commit in the ref's history. A request merged by squash or rebase commits the same files anew, so the finding has
// also landed once a commit on `ref`, since the base the finding was written on, adds its issue file at the same path.
// Only that path counts: an issue given the same number by hand while the request is open is not the finding. The
// ref's history is read, not its tree, so an issue file moved or deleted after it landed still counts.
export async function findingLanded(
  host: Repo,
  held: { number: number; sha: string },
  ref: string,
): Promise<boolean> {
  if (await inHistory(host, held.sha, ref)) return true;
  const run = gitIn(host.git, host.root);
  const issue = new RegExp(`^[^/]+/issues/${held.number}-[^/]+\\.md$`);
  const file = (
    await run(
      "diff-tree",
      "--no-commit-id",
      "--name-only",
      "-r",
      "-z",
      "--diff-filter=A",
      held.sha,
    )
  )
    .split("\0")
    .find(
      (path) => path.startsWith(SPECS) && issue.test(path.slice(SPECS.length)),
    );
  if (!file) return false;
  return (
    (await run(
      "log",
      "-1",
      "--format=%H",
      `${held.sha}^..${ref}`,
      "--",
      file,
    )) !== ""
  );
}

// Deletes the branch of each finding that has landed on `ref` and that no pending mark keeps. The base then gives the
// finding's number and issue, and knownIssues already leaves such a branch out, so the branch holds nothing more. A
// branch that moved since it was listed is left alone. A failure is logged and leaves the branch for the next base read.
export async function dropLandedFindings(
  host: Repo,
  ref: string,
): Promise<void> {
  try {
    for (const held of await findingBranches(host)) {
      if (await isPending(host, held.number)) continue;
      if (!(await findingLanded(host, held, ref))) continue;
      await gitIn(host.git, host.root)(
        "update-ref",
        "-d",
        `refs/heads/${held.branch}`,
        held.sha,
      ).catch((error) =>
        console.error(
          `[cleanup] could not delete branch ${held.branch}: ${(error as Error).message}`,
        ),
      );
    }
  } catch (error) {
    console.error(
      `[cleanup] could not list finding branches: ${(error as Error).message}`,
    );
  }
}

// Drops a finding's holding branch after its commit was written on a base that moved, so the number is free again.
export async function discardFinding(
  host: Repo,
  branch: string,
): Promise<void> {
  await markPending(host, branch, false);
  await gitIn(host.git, host.root)("update-ref", "-d", `refs/heads/${branch}`);
}
