// Owns the testing role: when its session is due, the live test it runs first, its deadline, and the host's check of what the session returns. Leaves the prompt and charters to testing-prompt.ts, the frame to frame.ts, the host gate to finding-gate/index.ts and the cadence to testing-cadence.ts.
import { checkFindings } from "../../domain/findings/index.ts";
import {
  fence,
  joinPrompts,
  projectInstructions,
  prompt,
} from "../../infrastructure/utils/index.ts";
import type { Job } from "../../domain/jobs/index.ts";
import { FINDER_MINUTES } from "../stage/index.ts";
import type { FinderRole, RoleHost, Track } from "./contract.ts";
import { deliverFinding } from "../finding-gate/index.ts";
import { liveTest } from "./live-test.ts";
import { markSession, testingDue, type TestingDue } from "./testing-cadence.ts";
import {
  checkTestingRules,
  finderPrompt,
  parseCharter,
} from "./testing-prompt.ts";
import { gateFor, readAt, stopped } from "./frame.ts";

export function testingRole(host: RoleHost): FinderRole {
  const { deps } = host;
  // A trigger whose session has been tried this run is not tried again in it.
  const attempted = new Set<string>();
  return {
    loop: "testing",
    async startIfDue(baseBranch, baseSha, track) {
      const open = await deps.read("fill testing", () => deps.tracker.issues());
      const due = await deps.read("fill testing", () =>
        testingDue(deps.state, deps.tracker, open, deps.clock.now()),
      );
      if (!due) return false;
      // A failed session leaves its trigger unspent for the next run, but is not retried within this one.
      const key =
        due.reason === "baseline"
          ? `baseline:${new Date(deps.clock.now()).toDateString()}`
          : `spec:${due.landed.join(",")}`;
      if (attempted.has(key)) return false;
      return startTesting(
        host,
        due,
        key,
        baseBranch,
        baseSha,
        track,
        attempted,
      );
    },
  };
}

// One testing session on the landed base: the live test first, then the agent, whose findings pass the host's check and replay.
function startTesting(
  host: RoleHost,
  due: TestingDue,
  key: string,
  baseBranch: string,
  baseSha: string,
  track: Track,
  attempted: Set<string>,
): boolean {
  const { deps } = host;
  const now = deps.clock.now();
  // A throwaway branch on the landed base, never an issue branch.
  const job = {
    number: 0,
    branch: `toddler/finder-${now}`,
    baseBranch,
    baseSha,
    status: "implementation",
    reviewRounds: 0,
    mergeFixRounds: 0,
  } satisfies Job;
  const startedAt = new Date(now).toISOString();
  // The run's deadline cancels this session's live test and finding delivery; the agent stage is not given it, as on main, so an agent still running past the deadline either completes normally or hits its own timeout.
  const deadline = new AbortController();
  return host.session(
    {
      role: "review",
      job,
      started: () => attempted.add(key),
      async body({ signal: stopping, reservation }) {
        const ended = new AbortController();
        if (deps.deadline !== undefined)
          deps.clock
            .wait(Math.max(0, deps.deadline - deps.clock.now()), ended.signal)
            .then(
              () => {
                if (!ended.signal.aborted) deadline.abort();
              },
              () => {},
            );
        const signal = AbortSignal.any([stopping, deadline.signal]);
        try {
          let liveBase = "";
          let liveBranch = baseBranch;
          try {
            const base = await deps.forge.base(baseBranch);
            if (base.branch) {
              await deps.git(["rev-parse", "--verify", `${base.ref}^{commit}`]);
              liveBase = base.branch === baseBranch ? baseSha : "";
              liveBranch = base.branch;
            }
          } catch {
            // An unknown landed ref must never run host commands.
          }
          if (liveBase) {
            job.baseSha = liveBase;
            job.baseBranch = liveBranch;
          }
          const liveBudget =
            deps.deadline === undefined
              ? 30 * 60_000
              : Math.min(
                  30 * 60_000,
                  Math.max(
                    0,
                    (deps.deadline -
                      deps.clock.now() -
                      FINDER_MINUTES * 60_000) /
                      2,
                  ),
                );
          const live =
            liveBase && liveBudget > 0
              ? await liveTest(
                  deps.root,
                  liveBase,
                  signal,
                  liveBudget,
                  deps.gitCommand,
                )
              : undefined;
          await deliverFinding(
            gateFor(deps, "testing"),
            live,
            liveBase,
            liveBranch,
            signal,
          );
          const result = await deps.stage(
            job,
            reservation.provider,
            "review",
            joinPrompts(
              [
                finderPrompt(
                  await projectInstructions(
                    deps.root,
                    deps.config.roles.testing.prompt,
                  ),
                  job.baseBranch,
                  job.baseSha,
                  deps.state.lastFinderSession,
                ),
                live
                  ? live.passed
                    ? prompt("testing/rules#live-passed", {
                        tail: fence(live.tail),
                      })
                    : prompt("testing/rules#live-failed", {
                        tail: fence(live.tail),
                      })
                  : undefined,
              ],
              "\n",
              live?.passed ? "\n" : "",
            ),
            reservation,
            false,
            true,
          );
          deps.endStage(job, "completed");
          // Only a session that ran spends its trigger; a failed one is tried again.
          markSession(deps.state, due, deps.clock.now());
          deps.save();
          const charter = parseCharter(result.stdout);
          const checked = checkTestingRules(
            charter,
            checkFindings(result.stdout, deps.state),
          );
          const replayed =
            (await deps.stages.replay?.(
              checked.kept,
              deps.state,
              liveBranch,
              signal,
            )) ?? checked.kept;
          if (replayed.length)
            await deliverFinding(
              {
                ...gateFor(deps, "testing"),
                agent: replayed,
                read: readAt(deps.root, job.baseSha),
              },
              undefined,
              liveBase,
              liveBranch,
              signal,
            );
          deps.state.droppedFindings =
            (deps.state.droppedFindings ?? 0) + checked.dropped;
          if (charter && charter !== "red base")
            deps.state.lastFinderSession = startedAt;
          deps.save();
        } finally {
          ended.abort();
        }
      },
      failed: (error, stopping) =>
        stopped("finder", error, AbortSignal.any([stopping, deadline.signal])),
    },
    track,
  );
}
