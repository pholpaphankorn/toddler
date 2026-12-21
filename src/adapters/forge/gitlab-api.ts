// Owns the glab calls every GitLab file makes: the CLI, one JSON API call and a paginated list; leaves what each call asks for to the files that make it.
import { type Config } from "../../domain/config/index.ts";
import { type Command } from "../../infrastructure/utils/index.ts";

export interface GitLab {
  cli(args: string[]): Promise<string>;
  api<T>(path: string, args?: string[]): Promise<T>;
  list<T>(path: string): Promise<T[]>;
}

export function gitlabClient(run: Command, root: string): GitLab {
  const cli = (args: string[]) => run("glab", args, { cwd: root });
  return {
    cli,
    async api<T>(path: string, args: string[] = []) {
      return JSON.parse(await cli(["api", path, ...args])) as T;
    },
    async list<T>(path: string) {
      const output = await cli([
        "api",
        path,
        "--paginate",
        "--output",
        "ndjson",
      ]);
      return output
        .split("\n")
        .filter(Boolean)
        .flatMap((line) => JSON.parse(line) as T[]);
    },
  };
}

export const gitlabProject = (config: Config) =>
  `projects/${encodeURIComponent(config.repository)}`;
