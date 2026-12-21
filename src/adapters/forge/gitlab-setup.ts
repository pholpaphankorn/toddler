// Owns GitLab's setup and doctor: the sign-in, the toddler labels, the project's access and merge options and doctor's project checks; leaves requests, issues and delivery to their own files.
import { spawnSync } from "node:child_process";
import { type Config } from "../../domain/config/index.ts";
import { forgeIssueChecks, setupLabels, specChildren } from "./labels.ts";
import { type GitLab, gitlabProject } from "./gitlab-api.ts";
import { specNumbers } from "./gitlab-body.ts";
import {
  type GitLabIssue,
  type GitLabLabel,
  type GitLabProject,
} from "./gitlab-payloads.ts";

export function gitlabSignIn(
  step: (cli: string, status: string[], login: string[]) => void,
) {
  const host = spawnSync("glab", ["config", "get", "host"], {
    encoding: "utf8",
  }).stdout?.trim();
  step(
    "glab",
    ["auth", "status"],
    ["auth", "login", "--hostname", host || "gitlab.com"],
  );
}

export function gitlabSetupLabels(config: Config, glab: GitLab) {
  const project = gitlabProject(config);
  return setupLabels(
    config,
    glab.cli,
    `${project}/labels`,
    "#ededed",
    async () =>
      (await glab.list<GitLabLabel>(`${project}/labels?per_page=100`)).map(
        (label) => label.name,
      ),
  );
}

export function gitlabDoctorChecks(
  config: Config,
  glab: GitLab,
): [string, () => Promise<string>][] {
  const project = gitlabProject(config);
  let labels: Promise<string[]> | undefined;
  const labelExists = async (name: string) =>
    (
      await (labels ??= glab
        .list<GitLabLabel>(`${project}/labels?per_page=100`)
        .then((items) => items.map((item) => item.name)))
    ).includes(name);
  const specChildrenCheck = async () => {
    const issues = (
      await glab.list<GitLabIssue>(
        `${project}/issues?state=opened&per_page=100`,
      )
    ).map((item) => ({
      number: item.iid,
      labels: item.labels,
      specs: specNumbers(item.description),
    }));
    const open = new Map<number, boolean>();
    for (const id of new Set(issues.flatMap((item) => item.specs)))
      open.set(
        id,
        (await glab.api<GitLabIssue>(`${project}/issues/${id}`)).state ===
          "opened",
      );
    return specChildren(
      config,
      issues.filter((item) => item.specs.some((id) => open.get(id))),
    );
  };
  return [
    [
      "GitLab",
      async () => {
        const repo = await glab.api<GitLabProject>(project);
        if (
          Math.max(
            repo.permissions?.project_access?.access_level ?? 0,
            repo.permissions?.group_access?.access_level ?? 0,
          ) < 30
        )
          throw new Error("Developer access needed to push issue branches");
        if (config.landing === "request" && config.mergeMethod === "rebase")
          throw new Error(
            "The rebase merge method is not supported on GitLab yet for requests",
          );
        if (config.landing === "request") {
          const option = repo.squash_option;
          if (config.mergeMethod === "squash" && option === "never")
            throw new Error(
              "The squash merge method is not allowed: the project's squash option is never",
            );
          if (config.mergeMethod === "merge" && option === "always")
            throw new Error(
              "The merge merge method is not allowed: the project always squashes",
            );
        }
        return `${repo.path_with_namespace}, base ${repo.default_branch}, landing ${config.landing}`;
      },
    ],
    ...forgeIssueChecks(
      config,
      async (name) => {
        if (!(await labelExists(name)))
          throw new Error(`Label not found: ${name}`);
        return name;
      },
      specChildrenCheck,
    ),
  ];
}
