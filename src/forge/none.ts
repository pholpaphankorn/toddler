// Owns the no-forge local landing: fast-forwarding the base branch; leaves the hosted forges to other files.
import { command, type Command } from "../process.ts";
import { type Config } from "../config/index.ts";
import type { Delivered, Delivery, Forge, Polled } from "./index.ts";
// Local landing: the base branch only moves by a fast-forward to the exact SHA, never under a dirty checkout.
export class NoneForge implements Forge {
  request?: { name: string };
  async hasRequest(): Promise<boolean> {
    return false;
  }
  private root: string;
  private gitCommand: Command;
  constructor(root: string, gitCommand: Command = command) {
    this.root = root;
    this.gitCommand = gitCommand;
  }
  private git(args: string[], raw = false) {
    return this.gitCommand("git", args, { cwd: this.root, raw });
  }
  private async ancestor(older: string, newer: string) {
    try {
      await this.git(["merge-base", "--is-ancestor", older, newer]);
      return true;
    } catch (error) {
      if ((error as { code?: unknown }).code === 1) return false;
      throw error;
    }
  }
  async base(branch?: string) {
    branch ??= await this.git(["branch", "--show-current"]);
    if (branch.startsWith("toddler/")) {
      branch = "";
      for (const candidate of ["main", "master"]) {
        try {
          await this.git(["rev-parse", "--verify", `refs/heads/${candidate}`]);
          branch = candidate;
          break;
        } catch {}
      }
    }
    if (!branch)
      throw new Error("Check out a branch for local issues to start from");
    return { branch, ref: `refs/heads/${branch}` };
  }
  // Dirty, staged and untracked paths of the checkout (ignored files left out).
  private async edited(): Promise<Set<string>> {
    const lists = await Promise.all([
      this.git(["diff", "--name-only", "-z", "--no-renames"], true),
      this.git(["diff", "--cached", "--name-only", "-z", "--no-renames"], true),
      this.git(["ls-files", "-z", "--others", "--exclude-standard"], true),
    ]);
    return new Set(lists.flatMap((list) => list.split("\0")).filter(Boolean));
  }
  async deliver(input: Delivery): Promise<Delivered> {
    const ref = `refs/heads/${input.base}`;
    let current = "";
    try {
      current = await this.git(["rev-parse", ref]);
      if (!(await this.ancestor(current, input.sha))) return { state: "moved" };
      if ((await this.git(["branch", "--show-current"])) === input.base) {
        // phol's uncommitted edits are never touched: only a landing that overlaps them waits.
        const edited = await this.edited();
        const overlap = (
          await this.git(
            ["diff", "--name-only", "-z", "--no-renames", current, input.sha],
            true,
          )
        )
          .split("\0")
          .filter((path) => edited.has(path));
        if (overlap.length) return { state: "uncommitted", paths: overlap };
        if ((await this.git(["branch", "--show-current"])) !== input.base)
          return { state: "uncommitted", paths: [] };
        input.signal?.throwIfAborted();
        try {
          await this.git([
            "merge",
            "--ff-only",
            "--no-overwrite-ignore",
            "--no-autostash",
            input.sha,
          ]);
        } catch {
          // Refused (say, an untracked file in the way): the base is unchanged, so wait like an overlap.
          if ((await this.git(["rev-parse", ref])) === current)
            return { state: "uncommitted", paths: [] };
          throw new Error("base moved");
        }
      } else {
        input.signal?.throwIfAborted();
        await this.git(["update-ref", ref, input.sha, current]);
      }
      if ((await this.git(["rev-parse", ref])) !== input.sha)
        return { state: "moved" };
      return { state: "landed" };
    } catch (error) {
      if (input.signal?.aborted) throw error;
      // Compare-and-swap lost: the base moved since it was read.
      try {
        if ((await this.git(["rev-parse", ref])) !== current)
          return { state: "moved" };
      } catch {}
      return { state: "refused", reason: (error as Error).message };
    }
  }
  async poll(job: {
    branch: string;
    sha: string;
    base: string;
  }): Promise<Polled> {
    return {
      state: (await this.ancestor(job.sha, `refs/heads/${job.base}`))
        ? "landed"
        : "none",
    };
  }
  doctorChecks(config: Config): [string, () => Promise<string>][] {
    return [
      ["Forge", async () => `none (nothing pushed; landing ${config.landing})`],
    ];
  }
}
