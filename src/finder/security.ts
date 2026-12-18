// Owns the security role: the host scans once a run, the decision which session is due, and the one session pass that both a run and the tests use. Private details never reach a prompt, a log or a public file. Leaves the scans, the vault and routing to src/security, the frame to frame.ts and the host gate to gate.ts.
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
import type { Finding } from "../findings/index.ts";
import { HostError } from "../host-error.ts";
import type { Job, State } from "../jobs.ts";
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
import { deliverFinding } from "./gate.ts";
import { gateFor } from "./frame.ts";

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
  // The host's scan results; no agent ran them. Read only when no pick is given.
  scan: () => Promise<{ alerts: Alert[]; failed: string[] }>;
  commit: string;
  changed: string[];
  sensitive: string[];
  now: number;
  vault: PrivateVault;
  to: Destinations;
  // The read-only finder session; it receives only the vault-guarded prompt.
  agent: (prompt: string) => Promise<string>;
  // Data classes the prompt carries beyond the threat-model text; each must be allowed by the charter, or nothing is sent.
  classes?: DataClass[];
  // The host's own check that a finding is real (a replay); never a model.
  verify: (finding: Finding) => Promise<boolean>;
  // The session the run's decision chose; absent, the pass decides it from `scan`.
  pick?: SecurityPick;
  // The red team's scratch repository, required when the pick is the red team.
  scratch?: string;
  // Receives what routing shared, after the log is masked and before the session is marked done.
  deliver?: (shared: Finding[]) => Promise<void>;
}

export interface PassResult {
  due: SecuritySession | undefined;
  failed: string[];
  shared: Finding[];
  stop?: string;
}

// One security session: its prompt, the agent, routing of the findings the host verified, and marking it done. Every security session runs through here.
export async function securityPass(deps: PassDeps): Promise<PassResult> {
  let pick = deps.pick;
  let failed: string[] = [];
  if (!pick) {
    const scanned = await deps.scan();
    failed = scanned.failed;
    pick = securityDecide(
      deps.state,
      { alerts: scanned.alerts, changed: deps.changed },
      deps.sensitive,
      new Set(),
      deps.now,
    );
    if (!pick) return { due: undefined, failed, shared: [] };
  }
  const { session } = pick;
  if (session.reason === "red-team" && !deps.scratch)
    throw new Error("The red team needs a scratch repository.");
  const prompt =
    session.reason === "red-team"
      ? redTeamPrompt(deps.scratch!, deps.vault)
      : securityPrompt(session, deps.vault);
  const output = await sendToProvider(deps.classes ?? [], () =>
    deps.agent(prompt),
  );
  const routed = await routeOutput(output, deps);
  await deps.deliver?.(routed.shared);
  if (session.reason === "red-team")
    deps.state.lastRedTeam = new Date(deps.now).toISOString();
  else markSecuritySession(deps.state, session, deps.commit, deps.now);
  return { due: session, failed, ...routed };
}

// The security role. Scans run once per run on the host, with no agent; a session starts only for a new alert, a sensitive change, the weekly threat model or the weekly red team. A session that failed is not retried in the run, and a stop holds until the run ends.
export function securityRole(host: RoleHost): FinderRole {
  const { deps } = host;
  const tried = new Set<string>();
  let halted = false;
  let scanned:
    { alerts: Alert[]; failed: string[]; changed: string[] } | undefined;
  const file = join(deps.root, ".sandcastle/security/private.jsonl");
  const ignored = (): boolean => {
    try {
      execFileSync("git", ["check-ignore", "-q", file], {
        cwd: deps.root,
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
      if (!advisoriesSupported(deps.config.forge)) {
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
        const { alerts, failed } = await (
          deps.securityScan ?? (() => runScans(scanners, hostExec, deps.root))
        )();
        const since = deps.state.securityCommit;
        let changed: string[] = [];
        if (since)
          try {
            changed = (
              await deps.git(["diff", "--name-only", `${since}..${baseSha}`])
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
        deps.state,
        seen,
        deps.config.securityPaths,
        tried,
        deps.clock.now(),
      );
      if (!pick) return false;
      const redTeam = pick.session.reason === "red-team";
      const now = deps.clock.now();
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
            if (redTeam) {
              scratch = createScratch();
              assertDisposable(scratch, deps.root, (dir) =>
                execFileSync("git", ["remote"], { cwd: dir, encoding: "utf8" })
                  .split("\n")
                  .filter(Boolean),
              );
            }
            const result = await securityPass({
              state: deps.state,
              scan: async () => seen,
              commit: baseSha,
              changed: seen.changed,
              sensitive: deps.config.securityPaths,
              now: deps.clock.now(),
              vault,
              to: {
                advisories: advisoriesSupported(deps.config.forge),
                file,
                isIgnored: ignored,
                append: (path, text) => {
                  mkdirSync(join(path, ".."), { recursive: true });
                  appendFileSync(path, text, { mode: 0o600 });
                },
                vault,
              },
              agent: async (prompt) => {
                const stage = await deps.stage(
                  job,
                  reservation.provider,
                  "security",
                  prompt,
                  reservation,
                  false,
                  true,
                  scratch,
                );
                log = stage.log;
                deps.endStage(job, "completed");
                return stage.stdout;
              },
              verify: async (finding) =>
                ((
                  await deps.stages.replay?.(
                    [finding],
                    deps.state,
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
                  { ...gateFor(deps, "security"), agent: shared },
                  undefined,
                  baseSha,
                  baseBranch,
                  signal,
                );
              },
            });
            deps.save();
            if (result.stop) {
              halted = true;
              console.error(`[security] stopped: ${result.stop}`);
            }
          },
          failed(error, signal) {
            scrub(log ?? (error as StageFailure).log);
            if (signal.aborted) return;
            if (error instanceof HostError) throw error;
            console.error(
              `[security] stopped: ${vault.redact((error as Error).message)}`,
            );
          },
          done() {
            if (scratch) rmSync(scratch, { recursive: true, force: true });
          },
        },
        track,
      );
    },
  };
}
