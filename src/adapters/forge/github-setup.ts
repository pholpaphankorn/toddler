// Owns GitHub's setup and doctor: the sign-in, the toddler labels, the merge methods the repository allows and doctor's repository checks; leaves requests, issues and delivery to their own files.
import { type Config } from "../../domain/config/index.ts";
import { forgeIssueChecks, setupLabels, specChildren } from "./labels.ts";

export const githubMethods = {
  merge: { allow: "allow_merge_commit", flag: "--merge" },
  squash: { allow: "allow_squash_merge", flag: "--squash" },
  rebase: { allow: "allow_rebase_merge", flag: "--rebase" },
} as const;

export type Gh = (args: string[]) => Promise<string>;

export function githubSignIn(
  step: (cli: string, status: string[], login: string[]) => void,
) {
  step(
    "gh",
    ["auth", "status", "--hostname", "github.com"],
    ["auth", "login", "--hostname", "github.com"],
  );
}

export function githubSetupLabels(config: Config, gh: Gh) {
  return setupLabels(
    config,
    gh,
    `repos/${config.repository}/labels`,
    "ededed",
    async () => {
      const output = await gh([
        "api",
        `repos/${config.repository}/labels?per_page=100`,
        "--paginate",
        "--jq",
        ".[] | @json",
      ]);
      return output
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line).name);
    },
    true,
  );
}

export function githubDoctorChecks(
  config: Config,
  gh: Gh,
): [string, () => Promise<string>][] {
  const checkLabel = async (name: string) => {
    const label = JSON.parse(
      await gh([
        "api",
        `repos/${config.repository}/labels/${encodeURIComponent(name)}`,
      ]),
    );
    if (label.name !== name)
      throw new Error(
        `Label ${name} has a different canonical name: ${label.name}`,
      );
    return name;
  };
  const specChildrenCheck = async () => {
    const [owner, name] = config.repository.split("/");
    const pages: any[] = JSON.parse(
      await gh([
        "api",
        "graphql",
        "--paginate",
        "--slurp",
        "-f",
        `query=query($owner: String!, $name: String!, $endCursor: String) { repository(owner: $owner, name: $name) { issues(states: OPEN, first: 100, after: $endCursor) { nodes { number labels(first: 100) { nodes { name } } parent { number state } } pageInfo { hasNextPage endCursor } } } }`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
      ]),
    );
    const errors = pages.flatMap((page) => page.errors ?? []);
    if (errors.length) throw new Error(JSON.stringify(errors));
    return specChildren(
      config,
      pages
        .flatMap((page) => page.data.repository.issues.nodes)
        .filter((issue: any) => issue.parent?.state === "OPEN")
        .map((issue: any) => ({
          number: issue.number,
          labels: issue.labels.nodes.map(
            (label: { name: string }) => label.name,
          ),
        })),
    );
  };
  return [
    [
      "GitHub",
      async () => {
        const repo = JSON.parse(
          await gh([
            "repo",
            "view",
            config.repository,
            "--json",
            "nameWithOwner,viewerPermission,defaultBranchRef",
          ]),
        );
        if (!["ADMIN", "MAINTAIN", "WRITE"].includes(repo.viewerPermission))
          throw new Error(
            "Repository write permission needed to push issue branches",
          );
        if (
          config.landing === "request" &&
          !JSON.parse(await gh(["api", `repos/${config.repository}`]))
            .allow_auto_merge
        )
          throw new Error("Repository does not allow auto-merge");
        if (config.landing === "request" && config.mergeMethod) {
          const allowed = JSON.parse(
            await gh(["api", `repos/${config.repository}`]),
          );
          if (!allowed[githubMethods[config.mergeMethod].allow])
            throw new Error(
              `Repository does not allow the ${config.mergeMethod} merge method`,
            );
        }
        return `${repo.nameWithOwner}, base ${repo.defaultBranchRef.name}, ${repo.viewerPermission}, landing ${config.landing}`;
      },
    ],
    ...forgeIssueChecks(config, checkLabel, specChildrenCheck),
  ];
}
