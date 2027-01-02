import test, { after } from "node:test";
import assert from "node:assert/strict";
import {
  config,
  fixture,
  parked,
  usage,
  fillSlots,
} from "../../runner-fixture.ts";
import { loadState, saveState } from "../../../src/domain/jobs/index.ts";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClock } from "../../fakes.ts";
import { StageFailure } from "../../../src/orchestration/stage/errors.ts";
import { StageCancelled } from "../../../src/orchestration/stage/index.ts";
import { HostError } from "../../../src/infrastructure/utils/index.ts";
import { captureConsole } from "../../capture-console.ts";
import { charters } from "../../../src/orchestration/finders/testing-prompt.ts";
import {
  defaultRoles,
  securityDecide,
} from "../../../src/orchestration/finders/index.ts";

// The same nine cases for each finder session, driven through the run's fill for finders. Each case reads only what a
// run shows from outside: the stage calls, the console line the session logs, and each state the run saved.

const EMPTY = `<sandcastle-findings>${JSON.stringify({ findings: [] })}</sandcastle-findings>`;

const roles = [
  {
    loop: "testing",
    prefix: "finder",
    mark: "lastBaselineSession",
    notDue: (state: Record<string, unknown>, at: string) => {
      state.lastBaselineSession = at;
    },
  },
  {
    loop: "refactoring",
    prefix: "refactoring",
    mark: "lastRefactoring",
    notDue: (state: Record<string, unknown>, at: string) => {
      state.lastRefactoring = at;
    },
  },
  {
    loop: "security",
    prefix: "security",
    mark: "lastThreatModel",
    notDue: (state: Record<string, unknown>, at: string) => {
      state.lastThreatModel = at;
      state.lastRedTeam = at;
    },
  },
] as const;

// Builds a run that holds only one finder loop and starts with that session due. `saved` holds the state after each save.
// With `disk`, every save also writes the state file a later run loads.
const disposable: string[] = [];
after(() => {
  for (const dir of disposable) rmSync(dir, { recursive: true, force: true });
});

function session(
  role: (typeof roles)[number],
  seams: Parameters<typeof fixture>[1] = {},
  disk?: string,
) {
  const clock = fakeClock();
  const saved: object[] = [];
  // Each stage's outcome is written here by the run's timing history, read back by the cases that check it.
  const dir = mkdtempSync(join(tmpdir(), "finder-gate-"));
  disposable.push(dir);
  const timingPath = join(dir, "timing.jsonl");
  const made = fixture(
    { loops: [role.loop] },
    {
      clock,
      timingPath,
      finderRoles: (host) =>
        defaultRoles(host, {
          securityScan: async () => ({ alerts: [], failed: [] }),
        }),
      save: () => {
        saved.push(structuredClone(made.runner.store.state));
        if (disk) saveState(disk, made.runner.store.state);
      },
      ...seams,
    },
  );
  made.tracker.issues = async () => [];
  const tracked: Promise<void>[] = [];
  const fill = () => fillSlots(made.runner, "main", (p) => tracked.push(p));
  return { ...made, clock, saved, tracked, fill, timingPath };
}

// The outcome of each stage the run ended, in order.
const stageOutcomes = (path: string) =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(
          (line) =>
            JSON.parse(line) as {
              event: string;
              outcome?: string;
              reason?: string;
            },
        )
        .filter((line) => line.event === "stage-end")
    : [];

// The value one cadence key holds in a state.
const markOf = (state: unknown, mark: string) =>
  (state as Record<string, unknown>)[mark];

// The mark a saved state carries, in any save of the run.
const markedIn = (saved: object[], mark: string) =>
  saved.some((state) => (state as Record<string, unknown>)[mark] !== undefined);

for (const role of roles) {
  test(`${role.loop}: a session that is not due starts no stage`, async () => {
    const made = session(role);
    role.notDue(
      made.runner.store.state as never,
      new Date(made.clock.now()).toISOString(),
    );
    let stages = 0;
    made.fakeStage.run = async () => {
      stages++;
      return { log: "", sha: "base", stdout: EMPTY, verification: "" };
    };
    await made.fill();
    await Promise.all(made.tracked);
    assert.equal(stages, 0);
  });

  test(`${role.loop}: a session that failed in this run is not tried again in it`, async () => {
    const made = session(role);
    let stages = 0;
    made.fakeStage.run = async () => {
      stages++;
      throw new StageFailure("agent failed");
    };
    const quiet = captureConsole("error");
    try {
      await made.fill();
      await Promise.all(made.tracked);
      await made.fill();
      await Promise.all(made.tracked);
    } finally {
      quiet.restore();
    }
    assert.equal(stages, 1);
    assert.equal(made.runner.store.state[role.mark], undefined);
  });

  test(`${role.loop}: no spare reservation for the provider starts no stage, and the next fill with one does`, async () => {
    let low = true;
    const made = session(role, {
      quotas: {
        reading: () =>
          low
            ? { ...usage(50), fiveHour: { remainingPercent: 12 } }
            : usage(50),
      },
    });
    let stages = 0;
    made.fakeStage.run = async () => {
      stages++;
      return { log: "", sha: "base", stdout: EMPTY, verification: "" };
    };
    await made.fill();
    await Promise.all(made.tracked);
    assert.equal(stages, 0);
    assert.equal(markedIn(made.saved, role.mark), false);
    low = false;
    await made.fill();
    await Promise.all(made.tracked);
    assert.equal(stages, 1);
    assert.equal(markedIn(made.saved, role.mark), true);
  });

  test(`${role.loop}: a session that cannot fit before the deadline starts no stage, and one that fits later does`, async () => {
    const clock = fakeClock();
    const made = session(role, {
      clock,
      deadline: clock.now() + 60 * 60_000,
    });
    let stages = 0;
    made.fakeStage.run = async () => {
      stages++;
      return { log: "", sha: "base", stdout: EMPTY, verification: "" };
    };
    await made.fill();
    await Promise.all(made.tracked);
    assert.equal(stages, 0);
    assert.equal(markedIn(made.saved, role.mark), false);
    // The next run has the time the first one lacked.
    const next = session(role, { clock, state: made.state });
    next.fakeStage.run = made.fakeStage.run;
    await next.fill();
    await Promise.all(next.tracked);
    assert.equal(stages, 1);
    assert.equal(markedIn(next.saved, role.mark), true);
  });

  test(`${role.loop}: a second session waits while one is running`, async () => {
    const made = session(role);
    const release = new AbortController();
    let stages = 0;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => (entered = resolve));
    made.fakeStage.run = async () => {
      stages++;
      entered();
      await parked(release.signal);
      return { log: "", sha: "base", stdout: EMPTY, verification: "" };
    };
    await made.fill();
    await made.fill();
    await started;
    assert.equal(stages, 1);
    release.abort();
    await Promise.all(made.tracked);
  });

  test(`${role.loop}: a completed session saves its mark and logs nothing`, async () => {
    const made = session(role);
    let stages = 0;
    made.fakeStage.run = async () => {
      stages++;
      return { log: "", sha: "base", stdout: EMPTY, verification: "" };
    };
    const quiet = captureConsole("error");
    try {
      await made.fill();
      await Promise.all(made.tracked);
    } finally {
      quiet.restore();
    }
    assert.equal(stages, 1);
    assert.equal(markedIn(made.saved, role.mark), true);
    assert.deepEqual(quiet.lines, []);
    assert.deepEqual(
      stageOutcomes(made.timingPath).map((end) => end.outcome),
      ["completed"],
    );
  });

  test(`${role.loop}: a stage failure logs a stop line and saves no mark`, async () => {
    const made = session(role);
    made.fakeStage.run = async () => {
      throw new StageFailure("agent failed");
    };
    const quiet = captureConsole("error");
    try {
      await made.fill();
      await Promise.all(made.tracked);
    } finally {
      quiet.restore();
    }
    assert.deepEqual(quiet.lines, [`[${role.prefix}] stopped: agent failed`]);
    assert.equal(markedIn(made.saved, role.mark), false);
    assert.deepEqual(
      stageOutcomes(made.timingPath).map((end) => [end.outcome, end.reason]),
      [["failed", "agent failed"]],
    );
  });

  test(`${role.loop}: an interrupt ends the session quietly and saves no mark`, async () => {
    const made = session(role);
    made.fakeStage.run = async () => {
      await parked(made.runner.control.stopping);
      throw new StageCancelled("stopped");
    };
    const quiet = captureConsole("error");
    try {
      await made.fill();
      made.runner.control.stop();
      await Promise.all(made.tracked);
    } finally {
      quiet.restore();
    }
    assert.deepEqual(quiet.lines, []);
    assert.equal(markedIn(made.saved, role.mark), false);
  });

  test(`${role.loop}: a host error ends the run`, async () => {
    const made = session(role);
    made.fakeStage.run = async () => {
      throw new HostError("forge unreachable");
    };
    const quiet = captureConsole("error");
    let outcome;
    try {
      outcome = await made.runner.run("main");
    } finally {
      quiet.restore();
    }
    assert.equal(outcome?.stop.kind, "host-error");
    assert.ok(
      outcome?.stop.kind === "host-error" &&
        outcome.stop.error instanceof HostError,
    );
    assert.equal(markedIn(made.saved, role.mark), false);
  });
}

// The keys each role's completed session writes into the saved state, beside its cadence mark. testedLanded, lastFinderSession
// and securitySeen are not written by this fixture's completed sessions, so they are not listed here.
const savedKeys: Record<string, string[]> = {
  testing: ["lastBaselineSession"],
  refactoring: ["lastRefactoring", "refactoredLanded"],
  security: ["lastThreatModel", "securityCommit"],
};

// The cadence a completed session saves is read back from disk by a later run, so the session is not due again in it.
for (const role of roles) {
  test(`${role.loop}: a mark saved to disk by a completed session keeps the session not due after a reload`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "finder-state-"));
    const path = join(dir, "state.json");
    try {
      // The weekly red team would also be due on a fresh state; seeding it leaves only this role's session due.
      const made = session(
        role,
        {
          state: {
            repository: config.repository,
            jobs: {},
            ...(role.loop === "security" && {
              lastRedTeam: new Date().toISOString(),
            }),
          } as never,
        },
        path,
      );
      made.fakeStage.run = async () => ({
        log: "",
        sha: "base",
        stdout: EMPTY,
        verification: "",
      });
      const quiet = captureConsole("error");
      try {
        await made.fill();
        await Promise.all(made.tracked);
      } finally {
        quiet.restore();
      }
      const saved = loadState(path, config.repository);
      const onDisk = markOf(saved, role.mark);
      assert.ok(onDisk !== undefined);
      for (const key of savedKeys[role.loop])
        assert.notEqual(markOf(saved, key), undefined, `${key} is saved`);
      const reloaded = session(
        role,
        { state: loadState(path, config.repository) as never },
        path,
      );
      let stages = 0;
      reloaded.fakeStage.run = async () => {
        stages++;
        return { log: "", sha: "base", stdout: EMPTY, verification: "" };
      };
      await reloaded.fill();
      await Promise.all(reloaded.tracked);
      assert.equal(stages, 0);
      const after = loadState(path, config.repository);
      assert.equal(markOf(after, role.mark), onDisk);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("security: a saved threat model keeps the threat model not due after a reload", async () => {
  const made = session(roles[2]);
  made.fakeStage.run = async () => ({
    log: "",
    sha: "base",
    stdout: EMPTY,
    verification: "",
  });
  const quiet = captureConsole("error");
  try {
    await made.fill();
    await Promise.all(made.tracked);
  } finally {
    quiet.restore();
  }
  const reloaded = structuredClone(made.saved.at(-1)) as never;
  const now = made.clock.now();
  const next = securityDecide(
    reloaded,
    { alerts: [], changed: [] },
    [],
    new Set(),
    now,
  );
  assert.equal(next?.session.reason, "red-team");
});

// Runs one fill against a state file on disk and reads the saved state back, as a later run would.
async function savedAfterRun(
  role: (typeof roles)[number],
  seams: Parameters<typeof session>[1] = {},
  {
    stdout = EMPTY,
    prepare,
  }: {
    stdout?: string;
    prepare?: (made: ReturnType<typeof session>) => void;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "finder-saved-"));
  disposable.push(dir);
  const path = join(dir, "state.json");
  const made = session(role, seams, path);
  prepare?.(made);
  made.fakeStage.run = async () => ({
    log: "",
    sha: "base",
    stdout,
    verification: "",
  });
  const quiet = captureConsole("error");
  try {
    await made.fill();
    await Promise.all(made.tracked);
  } finally {
    quiet.restore();
  }
  return loadState(path, config.repository);
}

const testingRole = roles.find((role) => role.loop === "testing")!;
const securityRole = roles.find((role) => role.loop === "security")!;

test("testing: a session with a charter saves lastFinderSession to disk", async () => {
  const saved = await savedAfterRun(
    testingRole,
    {},
    {
      stdout: `Charter: ${charters[0]}`,
    },
  );
  assert.notEqual(markOf(saved, "lastFinderSession"), undefined);
});

test("testing: a landed spec's session saves testedLanded to disk", async () => {
  const saved = await savedAfterRun(
    testingRole,
    {
      state: {
        repository: config.repository,
        jobs: {
          1: {
            number: 1,
            branch: "toddler/issue-1",
            baseBranch: "main",
            baseSha: "base",
            status: "landed",
            reviewRounds: 0,
            mergeFixRounds: 0,
            spec: 7,
          },
        },
      } as never,
    },
    {
      prepare: (made) => {
        made.tracker.lineage = async () => ({ spec: 7, blockers: [] });
      },
    },
  );
  assert.deepEqual(markOf(saved, "testedLanded"), [1]);
});

test("security: a fresh alert's session saves securitySeen to disk", async () => {
  const alert = {
    scanner: "semgrep",
    rule: "unsafe-deserialize",
    file: "src/blob.ts",
    symbol: "parseBlob",
    message: "unsafe deserialize",
    published: false,
  };
  const saved = await savedAfterRun(securityRole, {
    finderRoles: (host) =>
      defaultRoles(host, {
        securityScan: async () => ({ alerts: [alert], failed: [] }),
      }),
  });
  assert.equal((markOf(saved, "securitySeen") as unknown[]).length, 1);
});

test("security: the weekly red team saves lastRedTeam to disk", async () => {
  const saved = await savedAfterRun(securityRole, {
    state: {
      repository: config.repository,
      jobs: {},
      lastThreatModel: new Date(Date.now() + 1e9).toISOString(),
      securityCommit: "x",
    } as never,
  });
  assert.notEqual(markOf(saved, "lastRedTeam"), undefined);
});
