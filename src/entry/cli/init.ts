// Owns `toddler init`: writing the first config and proposing commands. Leaves running stages to run.ts and config rules to config/.
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { configPath, defaults, loadConfig } from "../../domain/config/index.ts";
import { command } from "../../infrastructure/utils/index.ts";
import { realClock } from "../../orchestration/scheduler/index.ts";
import { commitOnly } from "../../adapters/kit/index.ts";
import { sandboxedStage, startSiteControl } from "./run.ts";

// Has an agent propose the empty install, format and verify commands and writes those that pass. Returns lines to print.
async function proposeCommands(
  root: string,
  path: string,
  project: { install: string; format?: string; verify: string },
): Promise<string> {
  try {
    const config = loadConfig(root, { checkSkillNames: false });
    const control = await startSiteControl(config);
    let proposal;
    try {
      const stage = await sandboxedStage(
        config,
        root,
        { ...realClock },
        undefined,
        control.proxy,
      );
      proposal = await stage.proposeCommands({
        install: project.install,
        format: project.format ?? "",
        verify: project.verify,
      });
    } finally {
      await control.stop();
    }
    const { commands, notes } = proposal;
    Object.assign(project, commands);
    await writeFile(path, `${JSON.stringify(project, null, 2)}\n`);
    const written = Object.entries(commands).map(
      ([field, text]) => `Wrote ${field}: ${text}`,
    );
    return `\n${[...written, ...notes].join("\n")}`.trimEnd();
  } catch (error) {
    return `\nCommands not proposed: ${(error as Error).message}`;
  }
}

export async function init(root: string) {
  const path = configPath(root);
  if (existsSync(path)) {
    console.log(`${path} already exists.`);
    return;
  }
  let repository: string | undefined;
  let forge = "none";
  // Name the push remote: with no argument gh prefers an `upstream` remote, so a fork got its parent.
  let pushUrl: string[] = [];
  try {
    pushUrl = [
      await command("git", ["remote", "get-url", defaults.remote], {
        cwd: root,
      }),
    ];
  } catch {
    /* No such remote: let the CLI pick. */
  }
  try {
    repository = await command("gh", [
      "repo",
      "view",
      ...pushUrl,
      "--json",
      "nameWithOwner",
      "--jq",
      ".nameWithOwner",
    ]);
    if (repository) forge = "github";
  } catch {
    /* Try GitLab next. */
  }
  if (!repository) {
    try {
      repository = await command("glab", [
        "repo",
        "view",
        ...pushUrl,
        "--output",
        "json",
        "--jq",
        ".path_with_namespace",
      ]);
      if (repository) forge = "gitlab";
    } catch {
      /* Neither CLI could identify the repository. */
    }
  }
  let remotes = "";
  if (!repository) {
    try {
      remotes = await command("git", ["remote"], { cwd: root });
    } catch {
      /* Not a git repository. */
    }
  }
  await mkdir(join(root, ".sandcastle"), { recursive: true });
  const project = repository
    ? { forge, repository, install: "", verify: "" }
    : { forge: "none", install: "", verify: "" };
  await writeFile(path, `${JSON.stringify(project, null, 2)}\n`);
  const created = [".sandcastle/config.json"];
  const proposal = await proposeCommands(root, path, project);
  const ignore = join(root, ".sandcastle/.gitignore");
  if (!existsSync(ignore)) {
    await writeFile(
      ignore,
      ".env\nlogs/\nworktrees/\nstate.json\nstate.json.tmp\nrunner.lock\n",
    );
    created.push(".sandcastle/.gitignore");
  }
  const committed = commitOnly(root, created, "toddler: add config", "config");
  console.log(`Wrote ${path} for ${repository ?? "local issues (no forge repository found)"}.${remotes ? `\nGit remote(s) ${remotes.replaceAll("\n", ", ")} could not be read. Log in with gh or glab and rerun toddler init (remove the generated config first).` : ""}
${committed}${proposal}
Next:${repository ? `\n  0. Label issues ${defaults.issueLabel} or set \"issues\": \"files\".` : `\n  0. Write issues as .sandcastle/specs/<spec-number>-<slug>/issues/<number>-<slug>.md files (spec in spec.md beside issues/), labelled ${defaults.issueLabel} (files without it are drafts). Nothing is pushed. Approved work is fast-forwarded into the base branch; set "landing": "hold" to stop at approved.`}
  1. Optionally set "install" to a shell command that installs dependencies in each new sandbox (e.g. "npm ci"),
     and "verify" to a shell command that checks this project inside the sandbox (e.g. "npm test").
  2. Optionally put stack-specific agent notes in AGENTS.md or CLAUDE.md; agents read them from the worktree.
  3. Then run: toddler setup`);
}
