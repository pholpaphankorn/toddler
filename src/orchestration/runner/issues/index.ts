// Owns the implement-review loop's place in the run: filling the free slots with issues, and what is held back for quota. Each step has its own file: queue.ts reads, choose.ts picks, start.ts starts, work.ts works an issue through its stages, land.ts lands it and attend.ts handles its failures. Leaves which issues may start to backlog/ and planning/, and when to fill to the run loop.
import type { Base } from "../../../adapters/tracker/index.ts";
import type { RunEnd } from "../../../domain/outcome/index.ts";
import type { Track } from "../../finders/index.ts";
import { choose, closeQuotaWaits } from "./choose.ts";
import { readQueue } from "./queue.ts";
import { createIssueRun, type IssueParts } from "./record.ts";
import { start } from "./start.ts";

export interface Issues {
  // The run starts now: every issue gets a fresh failure budget the first time it is taken up.
  begin(): void;
  // Starts what fits in the free slots, in the background, on this base and its commit. True when that leaves the loop idle, so a finder may start.
  fill(base: Base, baseSha: string, track: Track): Promise<boolean>;
  // Whether the last fill left ready work without a provider; only then is a sleep worth it.
  readonly heldByQuota: boolean;
  // Told each time an issue newly needs a person; set by the session.
  onAttention?: () => void;
  // The run ended: waits for quota still open close their timing records.
  end(): void;
  report(): Pick<RunEnd, "quotaHeld">;
}

export function createIssues(parts: IssueParts): Issues {
  const run = createIssueRun(parts);
  return {
    begin: () => run.retried.clear(),
    async fill(base, baseSha, track) {
      const queue = await readQueue(run, base);
      // Choosing reserves quota and starting takes it over, with no wait in between, so no reservation is left behind.
      return start(run, choose(run, queue), base, baseSha, track);
    },
    get heldByQuota() {
      return run.heldByQuota;
    },
    get onAttention() {
      return run.onAttention;
    },
    set onAttention(tell) {
      run.onAttention = tell;
    },
    end: () => closeQuotaWaits(run),
    report: () => ({ quotaHeld: run.heldIssues }),
  };
}
