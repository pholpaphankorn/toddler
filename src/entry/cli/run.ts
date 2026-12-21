// Owns `toddler run`: the sandboxed stage, the site control and starting one run with them. Leaves what it shares with `toddler plan` to wiring.ts, the run loop to runner/index.ts and one run to run-session.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Config } from "../../domain/config/index.ts";
import { command, type Command } from "../../infrastructure/utils/index.ts";
import { sandboxProvider } from "../../infrastructure/sandbox/index.ts";
import { stageEnvironment } from "./sandbox-env.ts";
import {
  confineSandboxes,
  startSiteProxy,
  type ProxyDecision,
  type SiteProxy,
} from "../../infrastructure/sandbox/index.ts";
import { providerAdapters } from "../../adapters/providers/index.ts";
import { capSessions } from "../../orchestration/stage/index.ts";
import {
  loginMode,
  loadMachineSettings,
} from "../../infrastructure/utils/index.ts";
import { StreamQuota } from "../../domain/quota/index.ts";
import { RunLog, runSession } from "../../orchestration/run/index.ts";

import { forgeFacts, githubAccountBudget } from "../../adapters/forge/index.ts";
import { writeSummary } from "../../domain/outcome/index.ts";
import { Stage } from "../../orchestration/stage/index.ts";
import { type Clock } from "../../orchestration/scheduler/index.ts";
import { bundledSkillsPath } from "../../infrastructure/utils/index.ts";
import { registerProject } from "../../domain/timing/index.ts";
import { agentPlanner, skillText } from "../../orchestration/planning/index.ts";
import {
  gitIdentity,
  identityEnv,
  serverStartup,
} from "../../adapters/forge/index.ts";
import { deadlineFor, runnerFor, serverGit, wire } from "./wiring.ts";

// The sandbox every stage and verify runs in; only `toddler run` needs one.
export async function sandboxedStage(
  config: Config,
  root: string,
  clock: Clock,
  streams?: StreamQuota,
  proxy?: SiteProxy,
) {
  // Sandcastle imports declared .env keys into the sandbox. These belong to
  // the host only; agents use their private homes and subscription credentials.
  const provider = await sandboxProvider({
    mounts: [
      {
        hostPath: bundledSkillsPath,
        sandboxPath: bundledSkillsPath,
        readonly: true,
      },
    ],
    env: stageEnvironment(root, proxy),
  });
  return new Stage({
    sandcastle: await import("@ai-hero/sandcastle"),
    sandboxProvider: provider,
    config,
    root,
    git: serverGit(config),
    providers: providerAdapters,
    clock,
    recordStream: (provider, limits) =>
      streams?.record(provider, limits, () =>
        providerAdapters[provider].version(),
      ),
  });
}

// Starts the host proxy and confines sandboxes to it while rules are set; shared by `run` and `init`. `stop` undoes both.
export async function startSiteControl(
  config: Config,
  observe?: (decision: ProxyDecision) => void,
) {
  const proxy = await startSiteProxy(
    () => config.parentControl,
    () => config.providers,
    observe,
  );
  const unconfine = confineSandboxes(
    proxy,
    () => config.parentControl !== undefined,
    () => ({
      loopback: config.parentControl?.localhost === true,
      keychain: config.parentControl?.keychain === true,
    }),
  );
  return {
    proxy,
    stop: async () => {
      unconfine();
      await proxy.stop();
    },
  };
}

export async function run(
  root: string,
  config: Config,
  args: readonly string[],
) {
  let forgeCli: Command | undefined;
  if (loginMode() === "server") {
    forgeCli = await serverStartup({
      root,
      forge: config.forge,
      run: command,
      warn: console.warn,
    });
    const id = gitIdentity();
    if (id) Object.assign(process.env, identityEnv(id));
  }
  const wired = await wire(root, config, args);
  const { quotas, sessions, night } = wired;
  // Other projects on this computer may borrow from this project's history.
  registerProject(wired.timingPath);
  const deadline = deadlineFor(wired);
  // Every run has a host proxy, since the rules are only known for sure once the run's base branch is read; with no rules it lets everything through. Rules are read live, and sandboxes are confined to the proxy only while rules are set. Stopped when the run ends.
  const control = await startSiteControl(config);
  try {
    const runner = runnerFor(wired, {
      gh: forgeCli,
      account: forgeFacts[config.forge].accountBudget
        ? await githubAccountBudget({
            store: wired.machine,
            caps: loadMachineSettings().forgeBudget,
            gh: forgeCli ?? command,
            cwd: root,
            onCharge: (forge) => night.note({ forge }),
            onHold: () =>
              night.note({ wait: "forge budget", what: "forge call" }),
          })
        : undefined,
      stage: capSessions(
        await sandboxedStage(
          config,
          root,
          wired.clock,
          wired.streams,
          control.proxy,
        ),
        sessions,
      ),
      cleanLeftovers: true,
      deadline,
      planner: agentPlanner(
        (prompt) =>
          runner.planning.agent(
            prompt,
            AbortSignal.timeout(config.stageTimeoutMinutes * 60_000),
          ),
        skillText(config.roles.planning.skills),
      ),
    });
    await runner.forge.validatePushRemote?.(command);
    const version: string =
      JSON.parse(
        readFileSync(
          fileURLToPath(new URL("../../../package.json", import.meta.url)),
          "utf8",
        ),
      ).version ?? "unversioned";
    const stamp = new Date().toISOString().replaceAll(":", "-");
    const outcome = await runSession({
      runner,
      quotas,
      lockPath: join(root, ".sandcastle/runner.lock"),
      log: new RunLog(join(root, ".sandcastle/logs", `run-${stamp}.log`)),
      version,
      providers: config.providers,
      baseBranch: () => runner.defaultBranch(),
      // A provider with no login is stopped until a host login check passes; the other carries on.
      prepare: async () => {
        for (const provider of config.providers) {
          const warning = await providerAdapters[provider]
            .loginWarning()
            .catch(() => undefined);
          if (warning) console.log(`[login] WARN ${warning}`);
        }
        for (const provider of config.providers) {
          try {
            await providerAdapters[provider].login();
          } catch (error) {
            quotas.loginStop(
              provider,
              loginMode() === "server" ? (error as Error).message : "no login",
            );
          }
        }
      },
    });
    if (wired.server || deadline !== undefined)
      console.log(`Summary written to ${writeSummary(outcome, root, stamp)}`);
  } finally {
    // The proxy keeps the process alive, so it stops even when giving back the machine slots fails.
    try {
      await sessions.releaseAll();
    } finally {
      await control.stop();
    }
  }
}
