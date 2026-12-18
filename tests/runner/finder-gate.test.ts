import test from "node:test";
import assert from "node:assert/strict";
import { fixture, parked, usage } from "../runner-fixture.ts";
import { fakeClock } from "../fakes.ts";
import { StageFailure } from "../../src/stage/errors.ts";
import { StageCancelled } from "../../src/runner/issue.ts";
import { HostError } from "../../src/host-error.ts";
import { captureConsole } from "../capture-console.ts";

// The same nine cases for each finder session, driven through the Runner's fill for finders. Each case reads only what a
// run shows from outside: the stage calls, the console line the session logs, and the state it saves.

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

// Builds a run that holds only one finder loop and starts with that session due.
function session(
  role: (typeof roles)[number],
  seams: Parameters<typeof fixture>[1] = {},
) {
  const clock = fakeClock();
  const made = fixture(
    { loops: [role.loop] },
    {
      clock,
      securityScan: async () => ({ alerts: [], failed: [] }),
      ...seams,
    },
  );
  made.tracker.issues = async () => [];
  const tracked: Promise<void>[] = [];
  const fill = () => made.runner.fillFinder("main", (p) => tracked.push(p));
  return { ...made, clock, tracked, fill };
}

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

  test(`${role.loop}: no spare reservation for the provider starts no stage`, async () => {
    const made = session(role, {
      quotas: {
        reading: () => ({
          ...usage(50),
          fiveHour: { remainingPercent: 12 },
        }),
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
  });

  test(`${role.loop}: a session that cannot fit before the deadline starts no stage`, async () => {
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
    assert.ok(made.runner.state[role.mark] !== undefined);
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
    assert.equal(made.runner.state[role.mark], undefined);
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
    assert.equal(made.runner.state[role.mark], undefined);
  });

  test(`${role.loop}: a host error ends the run`, async () => {
    const made = session(role);
    made.fakeStage.run = async () => {
      throw new HostError("forge unreachable");
    };
    const quiet = captureConsole("error");
    try {
      await made.fill();
      await assert.rejects(Promise.all(made.tracked), HostError);
    } finally {
      quiet.restore();
    }
    assert.equal(made.runner.state[role.mark], undefined);
  });
}
