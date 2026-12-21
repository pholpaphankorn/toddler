// Owns the errors a stage raises: host failures, stage failures, timeouts, a broken worktree and an interrupted stage; leaves raising and handling them to the Stage.
import type { LimitSignal } from "../../adapters/providers/index.ts";
import type { Prompt } from "../../infrastructure/utils/index.ts";

// Git failed inside an issue's worktree, so the agent broke its state: the worktree is rebuilt from the branch.
export class WorktreeBroken extends Error {
  path: string;
  constructor(message: string, path: string) {
    super(message);
    this.path = path;
  }
}
// Anything else that goes wrong in a stage: pauses the issue, with the log.
export class StageFailure extends Error {
  log?: string;
  // Set when the provider refused the session for its own usage limit.
  limit?: LimitSignal;
  // Set when the agent's stream showed its login failing.
  login?: boolean;
  // Set when the agent run itself failed, such as a nonzero exit. Codex at its limit can exit 1 with no limit line, so only quota read afresh tells such an exit from a fault.
  agentFailed?: boolean;
  // Install, setup, idle timeout or agent error: the same stage may simply run again, within the failure budget.
  plain: boolean;
  // What the re-run of the stage is told: the agent's own mistake, not an infrastructure fault.
  note?: Prompt;
  // Set when verify failed after a review: the reviewer's own output, kept so its report is not lost.
  reviewStdout?: string;
  // Tokens and context size, when the agent finished before the stage failed.
  usage?: Record<string, number>;
  constructor(
    message: string,
    log?: string,
    limit?: LimitSignal,
    plain = false,
    note?: Prompt,
  ) {
    super(message);
    this.note = note;
    this.log = log;
    this.limit = limit;
    this.plain = plain;
    this.note = note;
  }
}
// A sandbox command stopped for running past commandTimeoutMinutes or printing past OUTPUT_CAP; Stage turns it into a retry, a note, or a failed verify.
export class CommandTimedOut extends Error {
  // "ran past 1 h" or "printed over 50 MB".
  reason: string;
  // What it printed last; empty for a timeout.
  tail: string;
  constructor(command: string, reason: string, tail = "") {
    super(`${command} ${reason}`);
    this.reason = reason;
    this.tail = tail;
  }
}
export class InstallTimedOut extends Error {
  timeout: CommandTimedOut;
  constructor(timeout: CommandTimedOut) {
    super(timeout.message);
    this.timeout = timeout;
  }
}

// The stage ended because the run was interrupted: not a failure of the work, so nothing is counted against it.
export class StageCancelled extends Error {}
