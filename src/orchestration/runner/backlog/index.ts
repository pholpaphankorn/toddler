// Owns the run's view of the work there is: the base it reads from, the issues that may start, and the record a fresh checkout is resumed from. Leaves the reads themselves to base.ts, choosing candidates to candidates.ts, resuming to resume.ts, adult issues to adult-notes.ts, the format check to planning/ and starting work to issues/.
import type { Base } from "../../../adapters/tracker/index.ts";
import type { Issue } from "../../../domain/issues/index.ts";
import type { JobStore } from "../../../domain/jobs/index.ts";
import type { RunEnd } from "../../../domain/outcome/index.ts";
import type { Activity } from "../control/index.ts";
import type { Outage } from "../outage/index.ts";
import type { Project } from "../project/index.ts";
import type { Workspace } from "../workspace/index.ts";
import { createBase } from "./base.ts";
import { createCandidates } from "./candidates.ts";
import { createResumption } from "./resume.ts";

export interface Backlog {
  // The base branch the run was started on; HEAD until it begins.
  readonly branch: string;
  // The run starts now, on this branch: attention set from here on waits for the next run.
  begin(baseBranch: string): void;
  // In a fresh checkout, which has no state, takes over what an earlier run left on the forge.
  resume(): Promise<void>;
  // The branch a run should start on, its rules taken over. A `plan` never retries a failed call.
  defaultBranch(plan?: boolean): Promise<string>;
  // From now on issues are read as they are on this base.
  readFrom(base: Base): Promise<void>;
  // The issues that may start now, malformed ones included: planning holds those back. A `preview` changes nothing.
  candidates(preview?: boolean): Promise<Issue[]>;
  // Landed, or approved and waiting for a person to land it.
  finished(number: number): boolean;
  // Spec and blockers as the tracker knows them; a failed read leaves them out.
  lineage(issue: Issue): Promise<{ spec?: number; blockers?: number[] }>;
  // Notes that an issue got a new job; after a resume that can mean it was started again.
  jobMade(number: number): void;
  // The run ended: drops the branches of findings that landed since the base was last read.
  end(): Promise<void>;
  report(): Pick<RunEnd, "resumed">;
}

// What the files behind this part share: where and when the run began.
export interface Beginning {
  branch: string;
  started: string;
}

export function createBacklog(parts: {
  project: Project;
  activity: Activity;
  outage: Outage;
  workspace: Workspace;
  store: JobStore;
}): Backlog {
  const { project, outage } = parts;
  const beginning: Beginning = {
    branch: "HEAD",
    started: new Date().toISOString(),
  };
  return {
    get branch() {
      return beginning.branch;
    },
    begin(baseBranch) {
      beginning.branch = baseBranch;
      project.timing?.record("run-start", undefined, { base: baseBranch });
      beginning.started = new Date().toISOString();
    },
    async lineage(issue) {
      try {
        return await outage.tracker.lineage(issue);
      } catch {
        return {};
      }
    },
    ...createBase(parts),
    ...createCandidates({ ...parts, beginning }),
    ...createResumption({ ...parts, beginning }),
  };
}
