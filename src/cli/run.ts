// Owns the sandboxed stage and the Runner wiring behind `toddler run` and `toddler plan`. Leaves the run loop to runner/index.ts and one run to run-session.ts.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NightLog } from "../night-summary.ts";
import { fileURLToPath } from "node:url";
import { type Config } from "../config/index.ts";
import { command, command as runCommand, type Command } from "../process.ts";
import { sandboxProvider } from "../sandbox.ts";
import { stageEnvironment } from "./sandbox-env.ts";
import {
  confineSandboxes,
  startSiteProxy,
  type ProxyDecision,
  type SiteProxy,
} from "../proxy.ts";
import { providerAdapters } from "../providers/index.ts";
import { systemMemoryGate } from "../memory-gate.ts";
import { SessionCap, capSessions } from "../session-cap.ts";
import { MachineStore, loginMode, loadMachineSettings } from "../machine.ts";
import { StreamQuota } from "../stream-quota.ts";
import { Quotas } from "../quota/index.ts";
import { loadStopConditions } from "../quota/index.ts";
import { sharedUsage } from "../quota/index.ts";
import { RunLog } from "./run-log.ts";
import { runSession } from "./run-session.ts";
import { loopFlags, selectLoops } from "../loops.ts";
import { Runner, httpsProbe } from "../runner/index.ts";
import { githubAccountBudget } from "../forge/index.ts";
import { writeSummary } from "../summary.ts";
import { loadState, saveState } from "../jobs.ts";
import { Stage } from "../stage/index.ts";
import { realClock, type Clock } from "../scheduler.ts";
import { loadRanker } from "../rankers/index.ts";
import { bundledSkillsPath } from "../skills.ts";
import { adultMinutes, estimateAdults } from "../adult-estimate.ts";
import { planJson, planText, previewFill } from "../plan.ts";
import { pooledHistory, registerProject } from "../timing-model.ts";
import { planTiming } from "../plan-estimates.ts";
import { cachedBacktest } from "../timing-backtest.ts";
import { agentPlanner, skillText } from "../planning/index.ts";
import { finishedIssues } from "../timing-similar.ts";
import { calibration, calibrationText } from "../timing-calibration.ts";
import {
  gitIdentity,
  identityEnv,
  serverStartup,
  withCredentialHelper,
} from "../gitauth.ts";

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

// In server mode git gets the forge token through a credential helper; host mode is untouched.
export const serverGit = (config: Config): Command =>
  loginMode() === "server" && config.forge !== "none"
    ? withCredentialHelper(runCommand, config.forge)
    : runCommand;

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

// The estimates and night forecast shown by `toddler plan` and handed to the planner.
async function timingFor(runner: Runner, root: string, config: Config) {
  const open = await runner.tracker.issues();
  const blockedBy = new Map<number, number[]>();
  await Promise.all(
    open.map(async (issue) =>
      blockedBy.set(issue.number, (await runner.lineage(issue)).blockers ?? []),
    ),
  );
  const timingPath = join(root, ".sandcastle/logs/timing.jsonl");
  let finished: ReturnType<typeof finishedIssues> = [];
  try {
    finished = finishedIssues(timingPath);
  } catch {
    /* History is optional. */
  }
  const pooled = pooledHistory(timingPath);
  const timing = planTiming({
    scheduler: runner.scheduler,
    issues: open.filter((issue) => !issue.labels.includes(config.adultLabel)),
    blockedBy,
    open: open.map((issue) => issue.number),
    startable: new Set(
      (await runner.candidates(true)).map((issue) => issue.number),
    ),
    finished,
    pooled,
    backtest: await cachedBacktest(finished, pooled, config.parallelLabel),
    parallelLabel: config.parallelLabel,
    provider: config.providers[0],
  });
  return { open, blockedBy, timing };
}

export async function run(mode: string, root: string, config: Config) {
  let forgeCli: Command | undefined;
  if (mode === "run" && loginMode() === "server") {
    forgeCli = await serverStartup({
      root,
      forge: config.forge,
      run: runCommand,
      warn: console.warn,
    });
    const id = gitIdentity();
    if (id) Object.assign(process.env, identityEnv(id));
  }
  const loops = selectLoops(config.loops, loopFlags(process.argv.slice(3)));
  const ranker = await loadRanker(root, config);
  const stopConditions = await loadStopConditions(root, config);
  const statePath = join(root, ".sandcastle/state.json");
  const state = loadState(statePath, config.repository);
  const machine = new MachineStore();
  const night = new NightLog(machine, root);
  const sessions = new SessionCap({
    store: machine,
    cap: () => loadMachineSettings().sessionCap,
    memory: systemMemoryGate(),
    onStart: (what) => night.note({ session: what }),
    onWait: (what, wait, detail) => night.note({ wait, what, detail }),
  });
  // Other projects on this computer may borrow from this project's history.
  if (mode === "run")
    registerProject(join(root, ".sandcastle/logs/timing.jsonl"));
  const streams = new StreamQuota(machine);
  const quotas = new Quotas(
    config,
    sharedUsage(machine, undefined, undefined, {
      read: (provider) => night.note({ quotaRead: provider }),
      backoff: () => night.note({ wait: "quota back-off", what: "usage read" }),
    }),
    stopConditions,
  );
  quotas.stream = streams;
  const clock = { ...realClock };
  const server = loginMode() === "server";
  const forIndex = process.argv.indexOf("--for");
  let deadline: number | undefined;
  if (forIndex >= 0) {
    const minutes = Number(process.argv[forIndex + 1]);
    if (!(minutes > 0))
      throw new Error("--for needs a number of minutes above 0");
    deadline = clock.now() + minutes * 60_000;
  }
  // Every run has a host proxy, since the rules are only known for sure once the run's base branch is read; with no rules it lets everything through. Rules are read live, and sandboxes are confined to the proxy only while rules are set. Stopped when the run ends.
  const control = mode === "run" ? await startSiteControl(config) : undefined;
  const proxy = control?.proxy;
  try {
    const runner = new Runner({
      root,
      git: serverGit(config),
      gh: forgeCli,
      account:
        mode === "run" && config.forge === "github"
          ? await githubAccountBudget({
              store: machine,
              caps: loadMachineSettings().forgeBudget,
              gh: forgeCli ?? command,
              cwd: root,
              onCharge: (forge) => night.note({ forge }),
              onHold: () =>
                night.note({ wait: "forge budget", what: "forge call" }),
            })
          : undefined,
      night,
      config,
      quotas,
      stage:
        mode === "run"
          ? capSessions(
              await sandboxedStage(config, root, clock, streams, proxy),
              sessions,
            )
          : undefined,
      slotWaits: () => sessions.waits,
      acquireSlot: (what, signal) => sessions.acquire(what, signal),
      clock,
      probe:
        config.forge === "none"
          ? undefined
          : httpsProbe(
              config.forge === "github"
                ? "github.com"
                : spawnSync("glab", ["config", "get", "host"], {
                    encoding: "utf8",
                  }).stdout?.trim() || "gitlab.com",
            ),
      ranker,
      state,
      timingPath: join(root, ".sandcastle/logs/timing.jsonl"),
      cleanLeftovers: mode === "run",
      diskFloor: loadMachineSettings().diskFloorGb * 1_000_000_000,
      deadline,
      server,
      loops,
      planner:
        mode === "run"
          ? agentPlanner(
              (prompt) =>
                runner.planAgent(
                  prompt,
                  AbortSignal.timeout(config.stageTimeoutMinutes * 60_000),
                ),
              skillText(config.roles.planning.skills),
            )
          : undefined,
      planTiming: async () => (await timingFor(runner, root, config)).timing,
      save: () => saveState(statePath, state),
    });
    if (mode === "plan") {
      await quotas.refresh();
      if (runner.tracker.readFrom) await runner.defaultBranch(true);
      const pass = previewFill(
        runner.scheduler,
        await runner.candidates(true),
        state.jobs,
      );
      const { open, blockedBy, timing } = await timingFor(runner, root, config);
      const adults = estimateAdults(
        open
          .filter((issue) => issue.labels.includes(config.adultLabel))
          .map((issue) => issue.number),
        blockedBy,
        adultMinutes(join(root, ".sandcastle/logs/timing.jsonl")),
      );
      console.log(
        process.argv.includes("--json")
          ? JSON.stringify(
              planJson(runner.scheduler, pass, adults, timing),
              null,
              2,
            )
          : planText(
              runner.scheduler,
              pass,
              adults,
              timing,
              calibrationText(
                calibration(join(root, ".sandcastle/logs/timing.jsonl")),
              ),
            ),
      );
      return;
    }
    await runner.forge.validatePushRemote?.(command);
    const version: string =
      JSON.parse(
        readFileSync(
          fileURLToPath(new URL("../../package.json", import.meta.url)),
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
        if (config.providers.includes("claude")) {
          const warning = await providerAdapters.claude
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
    if (server || deadline !== undefined)
      console.log(`Summary written to ${writeSummary(outcome, root, stamp)}`);
  } finally {
    await sessions.releaseAll();
    await control?.stop();
  }
}
