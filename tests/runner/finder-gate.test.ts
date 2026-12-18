import test from "node:test";
import assert from "node:assert/strict";
import { fixture, parked, usage } from "../runner-fixture.ts";
import { fakeClock } from "../fakes.ts";
import { StageFailure } from "../../src/stage/errors.ts";
import { StageCancelled } from "../../src/stage/index.ts";
import { HostError } from "../../src/host-error.ts";
import { captureConsole } from "../capture-console.ts";
import { defaultRoles, securityDecide } from "../../src/finder/index.ts";

// The same nine cases for each finder session, driven through the Runner's fill for finders. Each case reads only what a
// run shows from outside: the stage calls, the console line the session logs, and each state the Runner saved.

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
function session(
  role: (typeof roles)[number],
  seams: Parameters<typeof fixture>[1] = {},
) {
  const clock = fakeClock();
  const saved: object[] = [];
  const made = fixture(
    { loops: [role.loop] },
    {
      clock,
      finderRoles: (host) =>
        defaultRoles(host, {
          securityScan: async () => ({ alerts: [], failed: [] }),
        }),
      save: () => saved.push(structuredClone(made.runner.state)),
      ...seams,
    },
  );
  made.tracker.issues = async () => [];
  const tracked: Promise<void>[] = [];
  const fill = () => made.runner.fillFinder("main", (p) => tracked.push(p));
  return { ...made, clock, saved, tracked, fill };
}

// The mark a saved state carries, in any save of the run.
const markedIn = (saved: object[], mark: string) =>
  saved.some((state) => (state as Record<string, unknown>)[mark] !== undefined);

for (const role of roles) {
  test(`${role.loop}: a session that is not due starts no stage`, async () => {
    const made = session(role);
    role.notDue(
      made.runner.state as never,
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
    assert.equal(made.runner.state[role.mark], undefined);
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
    made.runner.deadline = undefined;
    await made.fill();
    await Promise.all(made.tracked);
    assert.equal(stages, 1);
    assert.equal(markedIn(made.saved, role.mark), true);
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
  });

  test(`${role.loop}: an interrupt ends the session quietly and saves no mark`, async () => {
    const made = session(role);
    made.fakeStage.run = async () => {
      await parked(made.runner.stopping.signal);
      throw new StageCancelled("stopped");
    };
    const quiet = captureConsole("error");
    try {
      await made.fill();
      made.runner.stopping.abort();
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

// The cadence a completed session saves is read back by a later run, so the session is not due again in it.
for (const role of roles.filter((r) => r.loop !== "security")) {
  test(`${role.loop}: a mark saved by a completed session keeps the session not due after a reload`, async () => {
    const made = session(role);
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
    const reloaded = session(role, {
      state: structuredClone(made.saved.at(-1)) as never,
    });
    let stages = 0;
    reloaded.fakeStage.run = async () => {
      stages++;
      return { log: "", sha: "base", stdout: EMPTY, verification: "" };
    };
    await reloaded.fill();
    await Promise.all(reloaded.tracked);
    assert.equal(stages, 0);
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
