// Owns the Project: what never changes during a run and any part may be handed, with host git and its failures. Leaves all run state to the parts and reading the config to domain/config/.
import {
  resolveParentControl,
  type Config,
} from "../../../domain/config/index.ts";
import type { NightLog } from "../../../domain/outcome/index.ts";
import { Timing } from "../../../domain/timing/index.ts";
import {
  command,
  HostError,
  type Command,
} from "../../../infrastructure/utils/index.ts";
import { realClock, type Clock } from "../../scheduler/index.ts";

// Reads the Parent Controls rules committed at a ref.
export type ReadRules = (
  ref: string,
) => ReturnType<typeof resolveParentControl>;

export interface Project {
  readonly root: string;
  readonly config: Config;
  readonly clock: Clock;
  // Git on the host, in the root unless told otherwise: a failure is a host fault that ends the run, except a full disk and merge-base finding no common commit.
  git(args: string[], cwd?: string): Promise<string>;
  // The git command itself, whose failures the caller handles.
  readonly gitCommand: Command;
  readonly readRules: ReadRules;
  // The timing history; none records nothing.
  readonly timing?: Timing;
  // Where waits and cleanup go for the night summary.
  readonly night?: NightLog;
}

export interface ProjectInputs {
  root: string;
  config: Config;
  clock?: Clock;
  git?: Command;
  // Default: from the project's git.
  readRules?: ReadRules;
  // Where the timing history goes; none records nothing.
  timingPath?: string;
  // Where waits and cleanup go for the night summary.
  night?: NightLog;
}

export function createProject({
  root,
  config,
  clock = { ...realClock },
  git: gitCommand = command,
  readRules = (ref) => resolveParentControl(root, { ref }),
  timingPath,
  night,
}: ProjectInputs): Project {
  return {
    root,
    config,
    clock,
    gitCommand,
    readRules,
    timing: timingPath ? new Timing(timingPath, () => clock.now()) : undefined,
    night,
    git: async (args, cwd = root) => {
      try {
        return await gitCommand("git", args, { cwd });
      } catch (error) {
        const code = (error as { code?: unknown } | undefined)?.code;
        if (code === "ENOSPC" || (code === 1 && args[0] === "merge-base"))
          throw error;
        throw new HostError((error as Error).message);
      }
    },
  };
}
