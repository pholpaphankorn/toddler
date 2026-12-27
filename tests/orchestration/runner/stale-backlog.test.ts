// Intent: spec 23, "Only an idle run may stop for lack of work", and an idle run whose role work ended "checks the
// backlog again". Work that ends while a fill pass reads the backlog can make an issue ready that the pass read as
// blocked or missing, so the run must read the backlog again before it stops.
import test from "node:test";
import assert from "node:assert/strict";
import { recordFindings } from "../../fakes.ts";
import { fixture, issue } from "../../runner-fixture.ts";

// The bug this pins: the fill read #2 as blocked, #1 landed before that pass ended, and the run called itself idle.
test("an issue whose blocker lands while the fill pass reads the backlog still starts in the same run", async () => {
  let entered!: () => void;
  let release!: () => void;
  let ended!: () => void;
  const landingEntered = new Promise<void>((resolve) => (entered = resolve));
  const landingReleased = new Promise<void>((resolve) => (release = resolve));
  const landingEnded = new Promise<void>((resolve) => (ended = resolve));
  const h = fixture(
    { forge: "none", landing: "request" },
    {
      landing: {
        land: (land) => async (item, signal) => {
          if (item.number !== 1) return land(item, signal);
          entered();
          await landingReleased;
          try {
            return await land(item, signal);
          } finally {
            ended();
          }
        },
      },
    },
  );
  h.tracker.issues = async () => [issue(1), issue(2)];
  // A pass reads its base and then asks whether #2 is blocked twice, for the format check and for the fill.
  let asks = 0;
  let asksInTheStalePass: number | undefined;
  let landing: "waiting" | "under way" | "ended" = "waiting";
  const base = h.forge.base;
  h.forge.base = async (...args) => {
    // The landing reads the base too; only a pass's own read starts a new count.
    if (landing !== "under way") {
      if (landing === "ended") asksInTheStalePass ??= asks;
      asks = 0;
    }
    return base(...args);
  };
  h.tracker.blocked = async (item, landed) => {
    if (item.number !== 2) return false;
    const answer = !landed!(1);
    asks++;
    // The fill has its answer; #1 now lands in full before that pass ends.
    if (asks === 2 && h.state.jobs[1] && landing === "waiting") {
      landing = "under way";
      await landingEntered;
      release();
      await landingEnded;
      await new Promise((resolve) => setImmediate(resolve));
      landing = "ended";
    }
    return answer;
  };
  const outcome = await h.runner.run("main");
  assert.deepEqual(outcome.landed, [1, 2]);
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
  assert.equal(
    asksInTheStalePass,
    2,
    "the blocker landed after the pass's last read of the backlog",
  );
});

// One finding the host gate writes as an issue.
const found = `<sandcastle-findings>${JSON.stringify({
  findings: [
    {
      title: "Late thing",
      kind: "bug",
      severity: "low",
      fingerprint: { role: "testing", rule: "r", file: "a.ts", symbol: "f" },
      steps: ["run it"],
      expected: { path: "a.ts", quote: "ok" },
      actual: "not ok",
      environment: { commit: "c", node: "n", git: "g", macos: "m" },
      evidence: "output",
      acceptance: [
        "a test reproduces this and fails on the base branch, then passes",
      ],
      handsOn: false,
      adult: false,
      askBefore: "none",
      repro: "false",
    },
  ],
})}</sandcastle-findings>`;

// The bug this pins: the fill read an empty backlog, the testing session wrote #1 and ended before that pass ended, and
// the run called itself idle.
test("an issue a finder writes while the fill pass reads the backlog still starts in the same run", async () => {
  const h = fixture({
    forge: "none",
    landing: "request",
    loops: ["implement-review", "testing"],
  });
  const written = recordFindings(h.tracker);
  h.tracker.issues = async () => written.map((_, i) => issue(i + 1));
  let release!: () => void;
  let wrote!: () => void;
  const sessionReleased = new Promise<void>((resolve) => (release = resolve));
  const findingWritten = new Promise<void>((resolve) => (wrote = resolve));
  const writeFinding = h.tracker.writeFinding;
  h.tracker.writeFinding = async (...args) => {
    try {
      return await writeFinding(...args);
    } finally {
      wrote();
    }
  };
  // Each pass starts by rechecking held requests, then reads the backlog twice: for the format check and for the fill.
  let pass = 0;
  let reads = 0;
  const recheck = h.runner.landing.recheck.bind(h.runner.landing);
  h.runner.landing.recheck = (signal) => {
    pass++;
    reads = 0;
    return recheck(signal);
  };
  let endedInPass: number | undefined;
  let busyAfterItEnded: boolean | undefined;
  const issues = h.tracker.issues;
  h.tracker.issues = async () => {
    const answer = await issues();
    // The fill has its answer; the session now writes #1 and gives its slot back before that pass ends.
    if (++reads === 2 && h.runner.finders.busy && endedInPass === undefined) {
      release();
      await findingWritten;
      await new Promise((resolve) => setImmediate(resolve));
      busyAfterItEnded = h.runner.finders.busy;
      endedInPass = pass;
    }
    return answer;
  };
  let startedInPass: number | undefined;
  const stage = h.fakeStage.run.bind(h.fakeStage);
  h.fakeStage.run = async (request) => {
    if (!request.finder) {
      startedInPass ??= pass;
      return stage(request);
    }
    await sessionReleased;
    return { log: "", sha: "base", stdout: found, verification: "" };
  };
  const outcome = await h.runner.run("main");
  assert.equal(written.length, 1);
  assert.deepEqual(outcome.landed, [1]);
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
  assert.equal(busyAfterItEnded, false, "the session ended inside the read");
  assert.ok(
    startedInPass! > endedInPass!,
    "the pass in which the session ended read the backlog without #1",
  );
});

// The bug this pins: with two finders due, the first wrote #1 and ended while the pass read the backlog, and the pass
// still started the second finder from that stale read, so #1 waited behind it.
test("a finder that ends while the fill pass reads the backlog does not let the next finder start before its issue", async () => {
  const order: string[] = [];
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let firstStarted = false;
  const h = fixture(
    {
      forge: "none",
      landing: "request",
      loops: ["implement-review", "a", "b"],
    },
    {
      finderRoles: (host) => {
        const role = (loop: string, body: () => Promise<void>) => ({
          loop,
          async startIfDue(
            baseBranch: string,
            baseSha: string,
            track: (promise: Promise<void>) => void,
          ) {
            if (loop === "a" ? firstStarted : order.includes("b")) return false;
            if (loop === "a") firstStarted = true;
            return host.session(
              {
                role: "review",
                job: {
                  number: 0,
                  branch: `toddler/finder-${loop}`,
                  baseBranch,
                  baseSha,
                  status: "implementation",
                  reviewRounds: 0,
                  mergeFixRounds: 0,
                },
                body,
                failed(error: unknown) {
                  throw error;
                },
              },
              track,
            );
          },
        });
        return [
          role("a", async () => {
            await released;
            order.push("a writes #1");
            written.push({} as never);
          }),
          role("b", async () => {
            order.push("b");
          }),
        ];
      },
    },
  );
  const written: unknown[] = [];
  h.tracker.issues = async () => written.map((_, i) => issue(i + 1));
  // Each pass starts by rechecking held requests, then reads the backlog twice: for the format check and for the fill.
  let reads = 0;
  const recheck = h.runner.landing.recheck.bind(h.runner.landing);
  h.runner.landing.recheck = (signal) => {
    reads = 0;
    return recheck(signal);
  };
  let finderEnded = false;
  const issues = h.tracker.issues;
  h.tracker.issues = async () => {
    const answer = await issues();
    // The fill has its answer; the first finder now writes #1 and gives its slot back before the pass ends.
    if (++reads === 2 && h.runner.finders.busy && !finderEnded) {
      finderEnded = true;
      release();
      while (h.runner.finders.busy)
        await new Promise((resolve) => setImmediate(resolve));
    }
    return answer;
  };
  const stage = h.fakeStage.run.bind(h.fakeStage);
  h.fakeStage.run = async (request) => {
    if (!request.finder) order.push("issue");
    return stage(request);
  };
  const outcome = await h.runner.run("main");
  assert.deepEqual(outcome.landed, [1]);
  assert.deepEqual(order.slice(0, 2), ["a writes #1", "issue"]);
  assert.equal(
    order.includes("b"),
    true,
    "the second finder still starts once the issue is done",
  );
});
