// Owns the security role: the host scans once a run, the decision which session is due, and the one session pass that both a run and the tests use. Private details never reach a prompt, a log or a public file. Leaves the scans, the vault and routing to src/security, the frame to frame.ts and the host gate to finding-gate/index.ts.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Finding } from "../../domain/findings/index.ts";
import {
  HostError,
  projectInstructions,
  type Prompt,
} from "../../infrastructure/utils/index.ts";
import type { Job, State } from "../../domain/jobs/index.ts";
import {
  PrivateVault,
  advisoriesSupported,
  assertDisposable,
  createScratch,
  markSecuritySession,
  redTeamDue,
  redTeamPrompt,
  routeOutput,
  runScans,
  scanners,
  hostExec,
  securityDue,
  securityPrompt,
  sendToProvider,
  type Alert,
  type DataClass,
  type Destinations,
  type SecurityDue,
} from "../security/index.ts";
import type { StageFailure } from "../stage/index.ts";
import type { FinderRole, RoleHost } from "./contract.ts";
import { deliverFinding } from "../finding-gate/index.ts";

// The weekly red team: a session of its own, in a scratch repository.
export type RedTeamDue = { reason: "red-team" };
export type SecuritySession = SecurityDue | RedTeamDue;

// The session a run starts. `key` is its reason, so a failed one is not tried again in the run.
export interface SecurityPick {
  session: SecuritySession;
  key: string;
}

// Chooses the session that is due. A reason already tried this run must not hide the later ones, so a tried reason sees no alerts or changes.
export function securityDecide(
  state: State,
  scanned: { alerts: Alert[]; changed: string[] },
  sensitive: string[],
  tried: ReadonlySet<string>,
  now: number,
): SecurityPick | undefined {
  const due = securityDue(
    state,
    tried.has("findings") ? [] : scanned.alerts,
    tried.has("sensitive") ? [] : scanned.changed,
    sensitive,
    now,
  );
  const session: SecuritySession | undefined =
    due ?? (redTeamDue(state, now) ? { reason: "red-team" } : undefined);
  if (!session) return undefined;
  if (tried.has(session.reason)) return undefined;
  return { session, key: session.reason };
}

export interface PassDeps {
  state: State;
  // Read when the session completes, so its mark is the completion time.
  clock: () => number;
  commit: string;
  vault: PrivateVault;
  to: Destinations;
  // The project's own instructions (roles.security.prompt), which take the place of the bundled ones.
  own: Prompt | undefined;
  // The read-only finder session; it receives only the vault-guarded prompt.
  agent: (prompt: Prompt) => Promise<string>;
  // Data classes the prompt carries beyond the threat-model text; each must be allowed by the charter, or nothing is sent.
  classes?: DataClass[];
  // The host's own check that a finding is real (a replay); never a model.
  verify: (finding: Finding) => Promise<boolean>;
  // The session the run's decision chose, before the session took its slot.
  pick: SecurityPick;
  // The red team's scratch repository, required when the pick is the red team.
  scratch?: string;
  // Receives what routing shared, after the log is masked and before the session is marked done.
  deliver?: (shared: Finding[]) => Promise<void>;
}

export interface PassResult {
  due: SecuritySession;
  shared: Finding[];
  stop?: string;
}

// One security session: its prompt, the agent, routing of the findings the host verified, and marking it done. Every security session runs through here.
export async function securityPass(deps: PassDeps): Promise<PassResult> {
  const { session } = deps.pick;
  if (session.reason === "red-team" && !deps.scratch)
    throw new Error("The red team needs a scratch repository.");
  const prompt =
    session.reason === "red-team"
      ? redTeamPrompt(deps.own, deps.scratch!, deps.vault)
      : securityPrompt(deps.own, session, deps.vault);
  const output = await sendToProvider(deps.classes ?? [], () =>
    deps.agent(prompt),
  );
  const routed = await routeOutput(output, deps);
  await deps.deliver?.(routed.shared);
  const now = deps.clock();
  if (session.reason === "red-team")
    deps.state.lastRedTeam = new Date(now).toISOString();
  else markSecuritySession(deps.state, session, deps.commit, now);
  return { due: session, ...routed };
}

// The host's scans of a run: alerts and the scanners that failed. No agent runs them.
export type SecurityScan = () => Promise<{ alerts: Alert[]; failed: string[] }>;

// A scratch folder that will not go throws its filesystem error, so the run classifies it as it would any other.
function removeScratch(dir: string | undefined) {
  if (dir) rmSync(dir, { recursive: true, force: true });
}

// The security role. Scans run once per run on the host, with no agent; a session starts only for a new alert, a sensitive change, the weekly threat model or the weekly red team. A session that failed is not retried in the run, and a stop holds until the run ends.
export function securityRole(
  host: RoleHost,
  scan: SecurityScan = () =>
    runScans(scanners, hostExec, host.parts.project.root),
): FinderRole {
  const { project, control, outage, agents, store } = host.parts;
  const { state } = store;
  const tried = new Set<string>();
  let halted = false;
  let scanned:
    { alerts: Alert[]; failed: string[]; changed: string[] } | undefined;
  const file = join(project.root, ".sandcastle/security/private.jsonl");
  const ignored = (): boolean => {
    try {
      execFileSync("git", ["check-ignore", "-q", file], {
        cwd: project.root,
        stdio: "ignore",
      });
      return true;
    } catch {
      return false;
    }
  };

  return {
    loop: "security",
    async startIfDue(baseBranch, baseSha, track) {
      if (halted) return false;
      // Without private advisories, details wait in the local file for a person; nothing more runs until that is dealt with.
      if (!advisoriesSupported(project.config.forge)) {
        let pending = false;
        try {
          pending = statSync(file).size > 0;
        } catch {}
        if (pending) {
          halted = true;
          console.error(
            `[security] stopped: a private disclosure is pending in ${file}. A person must arrange it and clear the file.`,
          );
          return false;
        }
      }
      if (!scanned) {
        const { alerts, failed } = await scan();
        const since = state.securityCommit;
        let changed: string[] = [];
        if (since)
          try {
            changed = (
              await project.git(["diff", "--name-only", `${since}..${baseSha}`])
            )
              .split("\n")
              .filter(Boolean);
          } catch {}
        scanned = { alerts, failed, changed };
        for (const name of failed)
          console.error(`[security] scan ${name} failed`);
      }
      const seen = scanned;
      const pick = securityDecide(
        state,
        seen,
        project.config.securityPaths,
        tried,
        project.clock.now(),
      );
      if (!pick) return false;
      const redTeam = pick.session.reason === "red-team";
      const now = project.clock.now();
      const job = {
        number: 0,
        branch: `toddler/security-${now}`,
        baseBranch: redTeam ? "main" : baseBranch,
        baseSha: redTeam ? "main" : baseSha,
        status: "implementation",
        reviewRounds: 0,
        mergeFixRounds: 0,
      } satisfies Job;
      const vault = new PrivateVault();
      try {
        vault.load(readFileSync(file, "utf8"));
      } catch {}
      // The session's own log and scratch folder: its log is masked once the details exist in the vault.
      let log: string | undefined;
      let scratch: string | undefined;
      // A removal failure, kept apart so it reaches the run ahead of the interrupt check in failed().
      let removal: unknown;
      const scrub = (path?: string) => {
        if (!path) return;
        try {
          writeFileSync(path, vault.redact(readFileSync(path, "utf8")));
        } catch {}
      };
      return host.session(
        {
          role: "security",
          job,
          started: () => tried.add(pick.key),
          async body({ signal, reservation }) {
            let original: unknown;
            try {
              if (redTeam) {
                scratch = createScratch();
                assertDisposable(scratch, project.root, (dir) =>
                  execFileSync("git", ["remote"], {
                    cwd: dir,
                    encoding: "utf8",
                  })
                    .split("\n")
                    .filter(Boolean),
                );
              }
              const result = await securityPass({
                state,
                clock: () => project.clock.now(),
                commit: baseSha,
                vault,
                own: await projectInstructions(
                  project.root,
                  project.config.roles.security.prompt,
                ),
                to: {
                  advisories: advisoriesSupported(project.config.forge),
                  file,
                  isIgnored: ignored,
                  append: (path, text) => {
                    mkdirSync(join(path, ".."), { recursive: true });
                    appendFileSync(path, text, { mode: 0o600 });
                  },
                  vault,
                },
                agent: async (prompt) => {
                  const stage = await agents.stage({
                    job,
                    role: "security",
                    prompt,
                    reservation,
                    finder: true,
                    repo: scratch,
                  });
                  log = stage.log;
                  agents.endStage(job, "completed");
                  return stage.stdout;
                },
                verify: async (finding) =>
                  ((
                    await agents.stages.replay?.(
                      [finding],
                      state,
                      // A red-team finding reproduces in its scratch repository, which is gone afterwards.
                      scratch ? "main" : baseBranch,
                      signal,
                      scratch,
                    )
                  )?.length ?? 1) > 0,
                pick,
                scratch,
                deliver: async (shared) => {
                  // Only now do the details exist in the vault; mask the session's own log.
                  scrub(log);
                  await deliverFinding(
                    { ...host.gate("security"), agent: shared },
                    undefined,
                    baseSha,
                    baseBranch,
                    signal,
                  );
                },
              });
              store.save();
              if (result.stop) {
                halted = true;
                console.error(`[security] stopped: ${result.stop}`);
              }
            } catch (error) {
              original = error;
              throw error;
            } finally {
              try {
                removeScratch(scratch);
              } catch (error) {
                removal = error;
                // A session already ending on a host failure keeps that error; the removal failure is logged beside it.
                if (!(original instanceof HostError)) throw error;
                console.error(
                  `[security] scratch removal failed: ${(error as Error).message}`,
                );
              }
            }
          },
          failed(error, signal) {
            scrub(log ?? (error as StageFailure).log);
            if (removal !== undefined)
              throw error instanceof HostError ? error : removal;
            if (signal.aborted) return;
            if (error instanceof HostError) throw error;
            console.error(
              `[security] stopped: ${vault.redact((error as Error).message)}`,
            );
          },
        },
        track,
      );
    },
  };
}
