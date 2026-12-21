import type { Clock } from "../src/orchestration/scheduler/index.ts";
import type { Delivery, Forge, Polled } from "../src/adapters/forge/index.ts";
import type { Tracker } from "../src/adapters/tracker/index.ts";

// The shared fakes, one per seam: the clock, the forge, the tracker and the sandbox. A test passes an object of its
// own overrides and the fake keeps everything else, so each test states only what it scripts. The runner fixture
// builds these and hands them back.

// A clock whose waits move the time forward at once: the fake time is the real time plus every wait that ran.
export function fakeClock(overrides: Partial<Clock> = {}): Clock {
  let skew = 0;
  return {
    now: () => Date.now() + skew,
    // Waiting yields one turn, so a due poll never starves the stage. A cancelled wait leaves the time alone.
    wait: async (ms, signal) => {
      await new Promise((resolve) => setImmediate(resolve));
      if (!signal?.aborted) skew += ms;
    },
    ...overrides,
  };
}

// A tracker that answers from its issues list and nothing else. `local` is a tracker of files: its references are
// local issue numbers and its branches never reach GitHub.
export function fakeTracker(
  local: boolean,
  overrides: Record<string, unknown> = {},
): Tracker & Record<string, unknown> {
  return {
    issues: async () => [],
    drafts: async () => [],
    readFrom: async () => undefined,
    blocked: async () => false,
    comments: async () => [],
    lineage: async () => ({ blockers: [] }),
    adultHistory: async () => [],
    knownIssues: async () => [],
    spec: async () => {
      throw new Error("unused");
    },
    requestReference: (item) =>
      local
        ? { ref: `local issue ${item.number}`, closes: "" }
        : { ref: `#${item.number}`, closes: `Closes #${item.number}\n\n` },
    branch: (number) => `toddler/${local ? "local" : "issue"}-${number}`,
    writePlan: async () => "applied",
    writeRepair: async () => "applied",
    writeFinding: async () => ({ number: 0, landed: "applied" }),
    closeWontfixFollowUps: async () => [],
    discardFinding: async () => undefined,
    markFindingPending: async () => undefined,
    close: async () => undefined,
    ...overrides,
  } as Tracker & Record<string, unknown>;
}

// A forge that records each call in `events` and remembers each delivered branch. A delivery lands at once on a
// forge with no request (`none`); otherwise it waits, and a poll reports it waiting until `landing` says it landed.
export function fakeForge(
  events: string[][],
  { none, landing }: { none: boolean; landing?: string },
  overrides: Record<string, unknown> = {},
): Forge & Record<string, unknown> {
  const delivered = new Set<string>();
  return {
    ...(none ? {} : { request: { name: "pull request" } }),
    hasRequest: async (branch: string) => !none && delivered.has(branch),
    base: async (branch = "main") => {
      events.push(["base", branch]);
      return { branch, ref: none ? branch : `origin/${branch}` };
    },
    poll: async ({ branch }: { branch: string }) => {
      events.push(["poll", branch]);
      return {
        state: !delivered.has(branch)
          ? "none"
          : landing === "request"
            ? "landed"
            : "waiting",
      } as Polled;
    },
    deliver: async (input: Delivery) => {
      events.push([
        "open",
        input.branch,
        input.sha,
        input.base,
        input.title,
        input.body,
      ]);
      delivered.add(input.branch);
      return none
        ? { state: "landed" }
        : { state: "waiting", url: "https://github.com/example/repo/pull/1" };
    },
    doctorChecks: () => [],
    ...overrides,
  } as unknown as Forge & Record<string, unknown>;
}

// The agent's review answer, as the review stage reads it from the sandbox.
export const report = (verdict = "approved") =>
  `<sandcastle-review>${JSON.stringify({
    verdict,
    findings: verdict === "approved" ? [] : ["Fix incorrect handling"],
    summary: "Corrected the handling",
    validation: "Checks passed",
  })}</sandcastle-review>`;

// The sandcastle module a real stage runs on: agents print nothing, a review run prints a passing report, and a
// sandbox runs every command as success.
export function fakeSandbox(overrides: Record<string, unknown> = {}) {
  return {
    codex: (model: string) => ({
      model,
      buildPrintCommand: () => ({ command: "cli", stdin: "" }),
    }),
    claudeCode: (model: string) => ({
      model,
      buildPrintCommand: () => ({ command: "cli", stdin: "" }),
    }),
    createSandbox: async ({ branch }: { branch: string }) => ({
      worktreePath: `/fixture/${branch}`,
      close: async () => ({}),
      exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      run: async ({ name }: { name: string }) => ({
        stdout: name.endsWith("review") ? report() : "done",
      }),
    }),
    ...overrides,
  };
}

// Records each finding the host writes as a forge issue through writeFinding, in write order.
export function recordFindings(tracker: Tracker) {
  const written: Parameters<Tracker["writeFinding"]>[0][] = [];
  tracker.writeFinding = async (finding) => {
    written.push(finding);
    return { number: written.length, landed: "applied" };
  };
  return written;
}
