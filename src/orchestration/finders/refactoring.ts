// Owns the refactoring role: when its review is due, the read-only session on the landed base and the host's check of what it returns. Leaves the cadence and hotspots to refactoring/, the frame to frame.ts and the host gate to finding-gate/index.ts.
import { checkFindings } from "../../domain/findings/index.ts";
import type { Job } from "../../domain/jobs/index.ts";
import { projectInstructions } from "../../infrastructure/utils/index.ts";
import {
  checkRefactoring,
  hostHotspots,
  markRefactoring,
  refactoringDue,
  refactoringPrompt,
} from "../refactoring/index.ts";
import type { FinderRole, RoleHost } from "./contract.ts";
import { deliverFinding } from "../finding-gate/index.ts";
import { gateFor, readAt, stopped } from "./frame.ts";

export function refactoringRole(host: RoleHost): FinderRole {
  const { deps } = host;
  // A failed session is not retried within this run.
  let tried = false;
  return {
    loop: "refactoring",
    async startIfDue(baseBranch, baseSha, track) {
      if (tried) return false;
      const due = refactoringDue(deps.state, deps.clock.now());
      if (!due) return false;
      const now = deps.clock.now();
      // A read-only session in its own branch name, never an issue branch.
      const job = {
        number: 0,
        branch: `toddler/refactoring-${now}`,
        baseBranch,
        baseSha,
        status: "implementation",
        reviewRounds: 0,
        mergeFixRounds: 0,
      } satisfies Job;
      return host.session(
        {
          role: "refactoring",
          job,
          // The attempt is marked once a slot is held, before the stage runs.
          started: () => {
            tried = true;
          },
          async body({ signal, reservation }) {
            const result = await deps.stage(
              job,
              reservation.provider,
              "refactoring",
              refactoringPrompt(
                await projectInstructions(
                  deps.root,
                  deps.config.roles.refactoring.prompt,
                ),
                baseBranch,
                baseSha,
                hostHotspots(deps.root, baseSha),
              ),
              reservation,
              false,
              true,
            );
            deps.endStage(job, "completed");
            const checked = checkRefactoring(
              checkFindings(result.stdout, deps.state),
            );
            deps.state.droppedFindings =
              (deps.state.droppedFindings ?? 0) + checked.dropped;
            // The shared replay gate keeps the order, so blockers stay ahead of what they block.
            const replayed =
              (await deps.stages.replay?.(
                checked.kept,
                deps.state,
                baseBranch,
                signal,
              )) ?? checked.kept;
            // The cadence is marked after the replay: a session that fails before it is due again.
            markRefactoring(deps.state, due, deps.clock.now());
            deps.save();
            await deliverFinding(
              {
                ...gateFor(deps, "refactoring"),
                agent: replayed,
                read: readAt(deps.root, baseSha),
              },
              undefined,
              baseSha,
              baseBranch,
              signal,
            );
          },
          failed: (error, signal) => stopped("refactoring", error, signal),
        },
        track,
      );
    },
  };
}
