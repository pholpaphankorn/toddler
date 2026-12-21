// The forge interface, its delivery types and connect(); leaves each forge's API calls to other files.
import { command, type Command } from "../../infrastructure/utils/index.ts";
import { type Config } from "../../domain/config/index.ts";
import { type Tracker } from "../tracker/index.ts";
import { FilesTracker } from "../tracker/index.ts";
import { GitHubForge } from "./github.ts";
import { NoneForge } from "./none.ts";
import { GitLabForge } from "./gitlab.ts";

export { GitHubForge, GitLabForge, NoneForge };
export { validatePushRemote } from "./push-remote.ts";
export {
  errorText,
  classifyForgeError,
  PushFailed,
  BaseFailed,
  isRejection,
} from "./errors.ts";
export { fetchTiming } from "./fetch.ts";
export {
  forgeFacts,
  forgeTokenNames,
  type ForgeFacts,
  type ForgeKind,
} from "./facts.ts";
export {
  AccountBudget,
  githubAccountBudget,
  type Cost,
  type Live,
} from "./account-budget.ts";

export interface Delivery {
  hold?: boolean;
  signal?: AbortSignal;
  branch: string;
  sha: string;
  base: string;
  // The job's request, if it has one.
  pr?: string;
  // The issue being landed.
  issue: number;
  title: string;
  body: string;
}
export type Delivered =
  | { state: "landed" }
  // Push landing: the base moved; `reason` is the forge's own words, kept in case it did not.
  | { state: "moved"; reason?: string }
  | { state: "waiting"; url: string }
  | { state: "refused"; reason: string }
  // Only NoneForge: the checked-out base has uncommitted edits the landing would touch; wait for phol to commit them.
  | { state: "uncommitted"; paths: string[] };
// `head`: the open request's head commit where the forge reports it; landing decides whether it is toddler's.
export type Polled = (
  | {
      state:
        | "none"
        | "landed"
        | "closed"
        | "review-required"
        | "conflict"
        | "behind"
        | "auto-merge-off"
        | "waiting";
    }
  | {
      state: "ci-failed";
      checks: { name: string; link: string; tail?: string }[];
    }
) & { head?: string };
export interface Forge {
  tracker?: Tracker;
  base(branch?: string): Promise<{ branch: string; ref: string }>;
  // Hands over one finished SHA; NoneForge and landing by push return landed, moved or refused; a job with a `pr` stays on the request path.
  deliver(job: Delivery): Promise<Delivered>;
  // `base` is the base branch name; NoneForge and landing by push read it.
  // `pr` marks a job that has a request.
  poll(job: {
    branch: string;
    sha: string;
    base: string;
    pr?: string;
  }): Promise<Polled>;
  // Landing by push has no request to say "Closes #N": the forge issue is closed here; none when the tracker is not the forge.
  closeIssue?(issue: number): (() => Promise<unknown>) | undefined;
  doctorChecks(config: Config): [string, () => Promise<string>][];
  // What this forge calls its requests; none on NoneForge.
  request?: { name: string };
  // True when the branch has an open, merged or closed request.
  hasRequest(branch: string): Promise<boolean>;
  // Every open request: its branch, address, head commit and base branch. Resume adopts the toddler ones; none on NoneForge.
  openRequests?(): Promise<
    { branch: string; url: string; head: string; base: string }[]
  >;
  // `toddler setup`'s sign-in; `step` runs one CLI's status check, else its login.
  signIn?(step: (cli: string, status: string[], login: string[]) => void): void;
  setupLabels?(): Promise<
    { name: string; operation: "lookup" | "create" | "conflict" }[]
  >;
  // Start-of-run check that the push remote is this forge's repository; none on NoneForge.
  validatePushRemote?(run: Command): Promise<void>;
}
export function connect(
  root: string,
  config: Config,
  git: Command = command,
  gh: Command = command,
) {
  const forge: Forge =
    config.forge === "none"
      ? new NoneForge(root, git)
      : config.forge === "gitlab"
        ? new GitLabForge(root, config, git, gh)
        : new GitHubForge(root, config, git, gh);
  const tracker =
    config.issues === "files"
      ? new FilesTracker(root, git, config.issueLabel, config.adultLabel)
      : forge.tracker!;
  return { forge, tracker };
}
export * from "./gitauth.ts";
