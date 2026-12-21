// Replays a finding's repro command on the base branch, in a sandbox with no agent, before the finding is written.
import type { State } from "../../domain/jobs/index.ts";
import type { Finding } from "../../domain/findings/index.ts";
import { CommandTimedOut } from "./errors.ts";
import {
  createSandbox,
  discardSandbox,
  exec,
  type SandboxHost,
} from "./sandbox.ts";

const REPLAYS = 2;

// Kept only when every replay fails. A finding with no repro cannot prove its failure and is not replayed.
export async function replayFindings(
  host: SandboxHost,
  findings: Finding[],
  state: State,
  baseBranch: string,
  signal: AbortSignal,
): Promise<Finding[]> {
  const kept: Finding[] = [];
  for (const [index, finding] of findings.entries()) {
    const command = finding.repro?.trim();
    if (!command) {
      state.droppedNoRepro = (state.droppedNoRepro ?? 0) + 1;
      continue;
    }
    let failedEvery = true;
    for (let run = 1; run <= REPLAYS && failedEvery; run++) {
      const branch = `toddler/replay-${host.clock.now()}-${index}-${run}`;
      // Only createSandbox and exec: no agent session ever starts here.
      const sandbox = await createSandbox(host, branch, baseBranch);
      try {
        // A hung repro did not fail on its own: it is not counted as a failure.
        const { exitCode } = await exec(host, sandbox, command, signal).catch(
          (error) => {
            if (!(error instanceof CommandTimedOut)) throw error;
            return { exitCode: 0 };
          },
        );
        failedEvery = exitCode !== 0;
      } finally {
        await discardSandbox(host, sandbox, 0, branch, "replay");
      }
    }
    if (failedEvery) kept.push(finding);
    else state.droppedFlaky = (state.droppedFlaky ?? 0) + 1;
  }
  return kept;
}
