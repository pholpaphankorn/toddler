// Owns the forge token's way to git: the credential helper, git identity and the token checks. Leaves running git and the forge calls to other files.
import { readFileSync } from "node:fs";
import { machineDir, settingsFile } from "../../infrastructure/utils/index.ts";
import { command, type Command } from "../../infrastructure/utils/index.ts";
import { HostError } from "../../infrastructure/utils/index.ts";
import { forgeFacts, forgeTokenNames, type ForgeKind } from "./index.ts";

// Server mode: the forge token comes from the environment (or a *_FILE path) and reaches git only
// through a credential helper, in the environment of the one git process that talks to the remote.
const helperVariable = "TODDLER_PUSH_TOKEN";

// Every variable that can hold the forge token; blanked in each sandbox environment. A function, since the forge facts load after this file when a forge imports it.
export const forgeTokenVariables = () => {
  const names = forgeTokenNames();
  return [...names, ...names.map((name) => `${name}_FILE`), helperVariable];
};

type ForgeName = ForgeKind;

export function readForgeToken(
  forge: ForgeName,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  for (const name of forgeFacts[forge].tokenVariables) {
    if (env[name]) return env[name];
    const file = env[`${name}_FILE`];
    if (file) return readFileSync(file, "utf8").trim() || undefined;
  }
}

const networkGit = new Set(["push", "fetch", "ls-remote", "pull", "clone"]);

// A git runner that supplies the token through a credential helper reading it from the child's own environment.
export function withCredentialHelper(
  run: Command,
  forge: ForgeName,
  env: NodeJS.ProcessEnv = process.env,
): Command {
  return (file, args = [], options = {}) => {
    const token = file === "git" ? readForgeToken(forge, env) : undefined;
    if (!token || !networkGit.has(args[0] ?? ""))
      return run(file, args, options);
    const user = forgeFacts[forge].tokenUser;
    const helper = `!f() { echo username=${user}; echo "password=$${helperVariable}"; }; f`;
    return run(file, args, {
      ...options,
      env: {
        ...env,
        [helperVariable]: token,
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "credential.helper",
        GIT_CONFIG_VALUE_0: "",
        GIT_CONFIG_KEY_1: "credential.helper",
        GIT_CONFIG_VALUE_1: helper,
      },
    });
  };
}

// A gh/glab runner whose child process gets the token (from the environment or a *_FILE path) in its own env.
export function withForgeCli(
  run: Command,
  forge: ForgeName,
  env: NodeJS.ProcessEnv = process.env,
): Command {
  // The forge CLI reads the first of its token variables.
  const { cli, tokenVariables } = forgeFacts[forge];
  const variable = tokenVariables[0];
  return (file, args = [], options = {}) => {
    const token = file === cli ? readForgeToken(forge, env) : undefined;
    if (!token) return run(file, args, options);
    return run(file, args, {
      ...options,
      env: { ...env, ...options.env, [variable]: token },
    });
  };
}

// Where a commit's author comes from: toddler's settings, else the GitHub App's identity.
export function gitIdentity(
  env: NodeJS.ProcessEnv = process.env,
  dir = machineDir(env),
): { name: string; email: string } | undefined {
  let file: any = {};
  try {
    file = JSON.parse(readFileSync(settingsFile(dir), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const name = env.TODDLER_GIT_NAME || file.gitName;
  const email = env.TODDLER_GIT_EMAIL || file.gitEmail;
  if (name && email) return { name, email };
  const app = file.githubApp;
  if (app?.slug && app?.id)
    return {
      name: `${app.slug}[bot]`,
      email: `${app.id}+${app.slug}[bot]@users.noreply.github.com`,
    };
}

export const identityEnv = (id: { name: string; email: string }) => ({
  GIT_AUTHOR_NAME: id.name,
  GIT_AUTHOR_EMAIL: id.email,
  GIT_COMMITTER_NAME: id.name,
  GIT_COMMITTER_EMAIL: id.email,
});

// A password after the user name, or a token-shaped user name; `ssh://git@host` and `https://oauth2@host` are no credential.
const userinfo =
  /:\/\/(?:[^/\s@:]+:[^/\s@]*@|(?:gh[pousr]_|github_pat_|glpat-)[^/\s@:]*@|[^/\s@:]{30,}@)/i;

// Reads git's effective configuration (includes followed) for a credential; names where, never the value.
export async function configCredentials(
  root: string,
  run: Command = command,
): Promise<string[]> {
  let out = "";
  try {
    out = await run(
      "git",
      [
        "config",
        "--show-origin",
        "--get-regexp",
        String.raw`^(http\.(.*\.)?extraheader|url\..*|remote\..*\.(url|pushurl))$`,
      ],
      { cwd: root },
    );
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return []; // exit 1: nothing matches
    throw error;
  }
  const found: string[] = [];
  for (const line of out.split("\n")) {
    const [origin = "", rest = ""] = line.split("\t");
    const space = rest.indexOf(" ");
    const key = space < 0 ? rest : rest.slice(0, space);
    const value = space < 0 ? "" : rest.slice(space + 1);
    const where = origin.replace(/^(file|command line|standard input):/, "");
    if (/^http\..*extraheader$/i.test(key) && value.trim())
      found.push(`${key} in ${where} sets an HTTP header`);
    else if (
      /^url\./i.test(key) &&
      (userinfo.test(key) || userinfo.test(value))
    )
      found.push(`a URL rewrite in ${where} embeds a credential`);
    else if (/^remote\./i.test(key) && userinfo.test(value))
      found.push(
        `remote ${key.replace(/^remote\.|\.(push)?url$/gi, "")} in ${where} has a URL that embeds a credential`,
      );
  }
  return found;
}

const botFix =
  "Use a GitHub App token (GitLab: a project access token, since a CI job token cannot open merge requests). With GitHub's checkout action, set persist-credentials: false.";
const isActionsBot = (login: string) =>
  /^(app\/)?github-actions(\[bot\])?$/i.test(login);
export const actionsBotMessage = `The token acts as github-actions[bot]: pull requests it opens start no checks, so landing would wait for checks that never run. ${botFix}`;

// Which bot the token acts as, or undefined when GitHub gives no answer.
export async function tokenLogin(
  token: string,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: typeof fetch = fetch,
): Promise<string | undefined> {
  try {
    const api = (env.GITHUB_API_URL || "https://api.github.com").replace(
      /\/$/,
      "",
    );
    const response = await fetcher(`${api}/graphql`, {
      method: "POST",
      headers: {
        authorization: `bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ query: "{ viewer { login } }" }),
    });
    if (!response.ok) return undefined;
    return (await response.json())?.data?.viewer?.login || undefined;
  } catch {
    return undefined;
  }
}

export interface ServerGitReport {
  failures: string[];
  warnings: string[];
  identityKnown: boolean;
}

export async function serverGitCheck(o: {
  root: string;
  forge: ForgeName | "none";
  env?: NodeJS.ProcessEnv;
  dir?: string;
  run?: Command;
  fetcher?: typeof fetch;
}): Promise<ServerGitReport> {
  const env = o.env ?? process.env;
  const dir = o.dir ?? machineDir(env);
  const report: ServerGitReport = {
    failures: [],
    warnings: [],
    identityKnown: true,
  };
  for (const found of await configCredentials(o.root, o.run))
    report.failures.push(
      `Git's configuration holds a credential: ${found}. ${botFix}`,
    );
  const facts = forgeFacts[o.forge];
  if (facts.local) return report;
  let token: string | undefined;
  try {
    token = readForgeToken(o.forge, env);
    if (!token)
      report.failures.push(
        `No forge token: set ${facts.tokenVariables.join(" or ")} (or the same name with _FILE) in the environment`,
      );
  } catch (error) {
    report.failures.push(
      `Cannot read the token file: ${(error as Error).message}`,
    );
  }
  if (token && facts.tokenLogin) {
    const login = await tokenLogin(token, env, o.fetcher);
    if (login === undefined) {
      report.identityKnown = false;
      report.warnings.push(
        "GitHub gave no identity for the token; the run checks the author of the first pull request it opens",
      );
    } else if (isActionsBot(login)) report.failures.push(actionsBotMessage);
  }
  if (!gitIdentity(env, dir))
    report.failures.push(
      `No commit identity: set gitName and gitEmail (or githubApp {slug, id}) in ${settingsFile(dir)}`,
    );
  return report;
}

// The environment overlay that blanks every forge token variable in a sandbox.
export const blankedTokenEnv = () =>
  Object.fromEntries(forgeTokenVariables().map((name) => [name, ""]));

// The env overlay every sandbox gets in server mode: no forge token, and the commit identity a fresh container lacks.
export const sandboxEnv = (id?: { name: string; email: string }) => ({
  ...blankedTokenEnv(),
  ...(id ? identityEnv(id) : {}),
});

// `toddler run` in server mode: refuses to start on a failed check, else returns the forge CLI runner.
export async function serverStartup(o: {
  root: string;
  forge: ForgeName | "none";
  run: Command;
  env?: NodeJS.ProcessEnv;
  dir?: string;
  fetcher?: typeof fetch;
  warn?: (message: string) => void;
}): Promise<Command | undefined> {
  const report = await serverGitCheck(o);
  if (report.failures.length) throw new Error(report.failures.join("\n"));
  for (const warning of report.warnings) o.warn?.(`WARN Git: ${warning}`);
  if (forgeFacts[o.forge].local) return undefined;
  const cli = withForgeCli(o.run, o.forge, o.env);
  return report.identityKnown ? cli : checkFirstAuthor(cli, o.root);
}

// After the first pull request opens, stops the run when its author is github-actions[bot].
export function checkFirstAuthor(gh: Command, root: string): Command {
  let verified = false;
  // A created PR whose author lookup failed: re-checked before the next gh call, so a retry cannot skip it.
  let pending: string | undefined;
  const verify = async (url: string) => {
    const author = JSON.parse(
      await gh("gh", ["pr", "view", url, "--json", "author"], { cwd: root }),
    ).author?.login;
    if (author && isActionsBot(author)) throw new HostError(actionsBotMessage);
    pending = undefined;
    verified = true;
  };
  return async (file, args = [], options = {}) => {
    if (pending) await verify(pending);
    const out = await gh(file, args, options);
    if (verified || args[0] !== "pr") return out;
    // Only a pull request this run opens: lists (landing polls, rechecks) may show earlier runs' work.
    if (args[1] !== "create") return out;
    const url = out.split("\n").pop()!.trim();
    if (!url) return out;
    pending = url;
    await verify(url);
    return out;
  };
}
