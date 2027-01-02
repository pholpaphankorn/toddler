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
import { readAt, stopped } from "./frame.ts";

export function testingRole(host: RoleHost): FinderRole {
  const { project, control, outage, agents, store } = host.parts;
  const { state } = store;
  // A trigger whose session has been tried this run is not tried again in it.
  const attempted = new Set<string>();
  return {
    loop: "testing",
    async startIfDue(baseBranch, baseSha, track) {
      const open = await outage.read("fill testing", () =>
        outage.tracker.issues(),
      );
      const due = await outage.read("fill testing", () =>
        testingDue(state, outage.tracker, open, project.clock.now()),
      );
      if (!due) return false;
      // A failed session leaves its trigger unspent for the next run, but is not retried within this one.
      const key =
        due.reason === "baseline"
          ? `baseline:${new Date(project.clock.now()).toDateString()}`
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
  const { project, control, outage, agents, store } = host.parts;
  const { state } = store;
  const now = project.clock.now();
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
        if (control.deadline !== undefined)
          project.clock
            .wait(
              Math.max(0, control.deadline - project.clock.now()),
              ended.signal,
            )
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
            const base = await outage.forge.base(baseBranch);
            if (base.branch) {
              await project.git([
                "rev-parse",
                "--verify",
                `${base.ref}^{commit}`,
              ]);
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
            control.deadline === undefined
              ? 30 * 60_000
              : Math.min(
                  30 * 60_000,
                  Math.max(
                    0,
                    (control.deadline -
                      project.clock.now() -
                      FINDER_MINUTES * 60_000) /
                      2,
                  ),
                );
          const live =
            liveBase && liveBudget > 0
              ? await liveTest(
                  project.root,
                  liveBase,
                  signal,
                  liveBudget,
                  project.gitCommand,
                )
              : undefined;
          await deliverFinding(
            host.gate("testing"),
            live,
            liveBase,
            liveBranch,
            signal,
          );
          const result = await agents.stage({
            job,
            role: "review",
            prompt: joinPrompts(
              [
                finderPrompt(
                  await projectInstructions(
                    project.root,
                    project.config.roles.testing.prompt,
                  ),
                  job.baseBranch,
                  job.baseSha,
                  state.lastFinderSession,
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
            finder: true,
          });
          agents.endStage(job, "completed");
          // Only a session that ran spends its trigger; a failed one is tried again.
          markSession(state, due, project.clock.now());
          store.save();
          const charter = parseCharter(result.stdout);
          const checked = checkTestingRules(
            charter,
            checkFindings(result.stdout, state),
          );
          const replayed =
            (await agents.stages.replay?.(
              checked.kept,
              state,
              liveBranch,
              signal,
            )) ?? checked.kept;
          if (replayed.length)
            await deliverFinding(
              {
                ...host.gate("testing"),
                agent: replayed,
                read: readAt(project.root, job.baseSha),
              },
              undefined,
              liveBase,
              liveBranch,
              signal,
            );
          state.droppedFindings =
            (state.droppedFindings ?? 0) + checked.dropped;
          if (charter && charter !== "red base")
            state.lastFinderSession = startedAt;
          store.save();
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
