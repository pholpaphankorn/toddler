// The forge outage state on its own: backoff, the shared rate-limit sleep, the offline waits and the stops that end them.
import test from "node:test";
import assert from "node:assert/strict";
import type { Timing } from "../../../../src/domain/timing/index.ts";
import { RankingError } from "../../../../src/domain/rankers/index.ts";
import { LocalInputError } from "../../../../src/adapters/tracker/index.ts";
import { HostError } from "../../../../src/infrastructure/utils/index.ts";
import type { Clock } from "../../../../src/orchestration/scheduler/index.ts";
import type { Config } from "../../../../src/domain/config/index.ts";
import { createControl } from "../../../../src/orchestration/runner/control/index.ts";
import {
  createOutage,
  FillReadFailed,
  ForgeAuthError,
  type RemoteInputs,
} from "../../../../src/orchestration/runner/outage/index.ts";
import {
  createRateLimit,
  type Account,
} from "../../../../src/orchestration/runner/outage/rate-limit.ts";
import { createProject } from "../../../../src/orchestration/runner/project/index.ts";
import { config } from "../../../runner-fixture.ts";

const MIN = 60_000;
const broken = () => new Error("HTTP 500");
const refused = () => new Error("API rate limit exceeded");
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

// A clock that moves only when told, waking each wait at its own time.
function manualClock() {
  let now = 0;
  let waits: { at: number; wake: () => void }[] = [];
  const clock: Clock = {
    now: () => now,
    wait: (ms, signal) =>
      new Promise((resolve) => {
        if (signal?.aborted) return resolve();
        waits.push({ at: now + ms, wake: resolve });
        signal?.addEventListener("abort", () => resolve(), { once: true });
      }),
  };
  return {
    clock,
    async pass(ms: number) {
      const end = now + ms;
      await turn();
      for (;;) {
        const due = waits.filter((wait) => wait.at <= end);
        if (!due.length) break;
        now = Math.max(now, Math.min(...due.map((wait) => wait.at)));
        const woken = waits.filter((wait) => wait.at <= now);
        waits = waits.filter((wait) => wait.at > now);
        for (const { wake } of woken) wake();
        await turn();
      }
      now = end;
    },
  };
}

type Scheduling = Parameters<typeof createOutage>[0]["scheduler"];
interface Setup extends RemoteInputs {
  forgeKind?: Config["forge"];
  clock?: Clock;
  timing?: Timing;
  scheduler?: Scheduling;
}
// GitLab's reset cannot be read, so a rate limit there sleeps 15 minutes.
function pieces({ forgeKind = "gitlab", clock, timing, ...rest }: Setup) {
  const time = manualClock();
  const project = {
    ...createProject({
      root: "",
      config: { ...config, forge: forgeKind },
      clock: clock ?? time.clock,
    }),
    timing,
  };
  const {
    scheduler = { nextPollAt: () => undefined, poll: async () => {} },
    gh = async () => assert.fail("unexpected gh call"),
    ...remote
  } = rest;
  const control = createControl({ project });
  return {
    given: { project, control, scheduler },
    remote: { ...remote, gh },
    control,
    time,
  };
}
// The whole part, with failed calls retried unless `begun` is false.
function setup(overrides: Setup = {}, begun = true) {
  const { given, remote, control, time } = pieces(overrides);
  const outage = createOutage({ ...given, remote });
  if (begun) outage.begin();
  return { outage, control, ...time };
}
// The rate limit alone, for what the part shows only through the calls that go through it.
function limitSetup(overrides: Setup = {}) {
  const { given, remote, control, time } = pieces(overrides);
  const limit = createRateLimit({ ...given, ...remote });
  return { limit, control, ...time };
}
// Whether a promise has settled yet, without waiting for it.
function watch<T>(promise: Promise<T>) {
  const seen: { done: boolean; value?: T; error?: unknown } = { done: false };
  promise.then(
    (value) => Object.assign(seen, { done: true, value }),
    (error) => Object.assign(seen, { done: true, error }),
  );
  return seen;
}
// A forge host that answers only while `up`; counts how often it was asked.
function host(up = false) {
  const state = { up, asked: 0 };
  const probe = async () => {
    state.asked++;
    return state.up;
  };
  return { state, probe };
}

test("backoff doubles from 1 minute up to 15", async () => {
  const { outage, pass } = setup();
  const delays: number[] = [];
  for (let i = 0; i < 6; i++) {
    const delay = await outage.failed("poll #1", broken());
    delays.push(delay / MIN);
    await pass(delay);
  }
  assert.deepEqual(delays, [1, 2, 4, 8, 15, 15]);
});

test("a call failing nonstop for an hour ends the run, and not a minute before", async () => {
  const { outage, pass } = setup();
  for (let i = 0; i < 4; i++) {
    await outage.failed("poll #1", broken());
    await pass(15 * MIN - 1);
  }
  await outage.failed("poll #1", broken());
  await pass(4);
  await assert.rejects(outage.failed("poll #1", broken()), (error) => {
    assert.ok(error instanceof HostError);
    assert.match(error.message, /poll #1 has failed nonstop for 1 h: HTTP 500/);
    return true;
  });
});

test("a gap of over 15 minutes past the retry starts the count again", async () => {
  const { outage, pass } = setup();
  await outage.failed("poll #1", broken());
  await pass(MIN + 15 * MIN);
  assert.equal(await outage.failed("poll #1", broken()), 2 * MIN);
  await pass(2 * MIN + 15 * MIN + 1);
  assert.equal(await outage.failed("poll #1", broken()), MIN);
});

test("a call that worked again starts its count again", async () => {
  const { outage } = setup();
  await outage.failed("poll #1", broken());
  outage.recovered("poll #1");
  assert.equal(outage.backingOff("poll #1"), false);
  assert.equal(await outage.failed("poll #1", broken()), MIN);
});

test("each call backs off on its own, until its own retry", async () => {
  const { outage, pass } = setup();
  await outage.failed("poll #1", broken());
  assert.equal(outage.backingOff("poll #1"), true);
  assert.equal(outage.backingOff("poll #2"), false);
  await pass(MIN);
  assert.equal(outage.backingOff("poll #1"), false);
});

test("only a read the fill needs holds the fill back", async () => {
  const { outage } = setup();
  await outage.failed("poll #1", broken());
  assert.equal(outage.fillBackingOff(0), false);
  await outage.failed("fill base", broken());
  assert.equal(outage.fillBackingOff(0), true);
  assert.equal(outage.fillBackingOff(MIN), false);
});

test("the next retry is the soonest one owed since the pass began", async () => {
  const { outage } = setup();
  await outage.failed("poll #1", broken());
  await outage.failed("poll #2", broken());
  await outage.failed("poll #2", broken());
  assert.equal(outage.retryAt(0), MIN);
  assert.equal(outage.retryAt(MIN), 2 * MIN);
  assert.equal(outage.retryAt(2 * MIN), undefined);
});

test("an expired login throws a forge login error", async () => {
  const { outage } = setup();
  await assert.rejects(
    outage.failed("poll #1", new Error("HTTP 401")),
    ForgeAuthError,
  );
});

test("a rate limit is one sleep shared by every caller", async () => {
  const { outage, pass } = setup();
  const first = watch(outage.failed("poll #1", refused()));
  await pass(5 * MIN);
  const second = watch(outage.failed("poll #2", refused()));
  await pass(10 * MIN - 1);
  assert.deepEqual([first.done, second.done], [false, false]);
  await pass(1);
  assert.deepEqual([first.value, second.value], [0, 0]);
  assert.equal(outage.report().rateLimitedMs, 15 * MIN);
  const open = watch(outage.waitOpen());
  await turn();
  assert.equal(open.done, true, "no sleep is left running");
});

test("a rate limit sleeps until the reset GitHub gives and holds the account until then", async () => {
  const held: number[] = [];
  const account: Account = {
    charge: async () => true,
    cooldown: async (until) => void held.push(until),
  };
  const { limit, pass } = limitSetup({
    forgeKind: "github",
    account,
    gh: async () =>
      JSON.stringify({
        resources: {
          core: { remaining: 0, reset: 7 * 60 },
          search: { remaining: 9, reset: 50 * 60 },
        },
      }),
  });
  const slept = watch(limit.sleep("HTTP 429"));
  await pass(7 * MIN - 1);
  assert.equal(slept.done, false);
  await pass(1);
  assert.equal(slept.value, true);
  assert.deepEqual(held, [7 * MIN]);
});

// Both sides await as budget.ts does; who goes first hangs on the order they joined the one sleep.
test("after a rate limit the call that was refused goes before the ones held at the gate", async () => {
  const { limit, pass } = limitSetup();
  const order: string[] = [];
  const refusedCall = (async () => {
    await limit.sleep("HTTP 429");
    await limit.gate();
    order.push("refused");
  })();
  const heldCall = (async () => {
    await limit.gate();
    order.push("held");
  })();
  await pass(15 * MIN - 1);
  assert.deepEqual(order, []);
  await pass(1);
  await Promise.all([refusedCall, heldCall]);
  assert.deepEqual(order, ["refused", "held"]);
});

test("a stop cuts a rate-limit sleep short and says so", async () => {
  const { limit, control, pass } = limitSetup();
  const slept = watch(limit.sleep("HTTP 429"));
  await pass(MIN);
  control.stop();
  await turn();
  assert.equal(slept.value, false);
  assert.equal(limit.report().rateLimitedMs, MIN);
});

test("quota is still polled during a rate-limit sleep", async () => {
  const time = manualClock();
  const polls: number[] = [];
  const { outage } = setup({
    clock: time.clock,
    scheduler: {
      nextPollAt: () => (polls.length + 1) * 4 * MIN,
      poll: async () => void polls.push(time.clock.now() / MIN),
    },
  });
  void outage.failed("poll #1", refused());
  await time.pass(15 * MIN);
  assert.deepEqual(polls, [4, 8, 12]);
});

test("a guarded call that fails is skipped until its backoff ends", async () => {
  const { outage, pass } = setup();
  let calls = 0;
  const ask = () =>
    outage.guarded("comments #1", async () => {
      if (++calls === 1) throw broken();
      return "answer";
    });
  assert.equal(await ask(), undefined);
  assert.equal(await ask(), undefined);
  assert.equal(calls, 1);
  await pass(MIN);
  assert.equal(await ask(), "answer");
});

test("a guarded call that waits asks again itself once the backoff ends", async () => {
  const { outage, pass } = setup();
  let calls = 0;
  const asked = watch(
    outage.guarded(
      "comments #1",
      async () => {
        if (++calls === 1) throw broken();
        return "answer";
      },
      true,
    ),
  );
  await pass(MIN - 1);
  assert.deepEqual([calls, asked.done], [1, false]);
  await pass(1);
  assert.equal(asked.value, "answer");
});

test("a stop ends a waiting guarded call with its own failure", async () => {
  const { outage, control, pass } = setup();
  const failure = broken();
  const asked = watch(
    outage.guarded("comments #1", () => Promise.reject(failure), true),
  );
  await pass(1);
  control.stop();
  await turn();
  assert.equal(asked.error, failure);
});

for (const wait of [false, true])
  test(`a guarded call refused for a rate limit is asked again after the sleep, ${wait ? "with" : "without"} wait`, async () => {
    const { outage, pass } = setup();
    let calls = 0;
    const asked = watch(
      outage.guarded(
        "comments #1",
        async () => {
          if (++calls === 1) throw refused();
          return "answer";
        },
        wait,
      ),
    );
    await pass(15 * MIN);
    assert.equal(asked.value, "answer");
  });

test("a guarded call that fails offline is a failed read, or its own error when it waits", async () => {
  const { outage } = setup({ probe: host().probe });
  const failure = broken();
  const call = () => Promise.reject(failure);
  await assert.rejects(outage.guarded("comments #1", call), (error) => {
    assert.ok(error instanceof FillReadFailed);
    assert.deepEqual([error.key, error.cause], ["comments #1", failure]);
    return true;
  });
  await assert.rejects(
    outage.guarded("comments #1", call, true),
    (error) => error === failure,
  );
});

test("a guarded call passes host and ranking errors on at once", async () => {
  const { outage } = setup();
  for (const failure of [new HostError("host"), new RankingError("rank")])
    await assert.rejects(
      outage.guarded("comments #1", () => Promise.reject(failure)),
      (error) => error === failure,
    );
  assert.equal(outage.backingOff("comments #1"), false);
});

test("a failed forge read says which read it was and keeps the cause", async () => {
  const { outage } = setup();
  const failure = broken();
  await assert.rejects(
    outage.read("fill base", () => Promise.reject(failure)),
    (error) => {
      assert.ok(error instanceof FillReadFailed);
      assert.deepEqual([error.key, error.cause], ["fill base", failure]);
      return true;
    },
  );
});

for (const failure of [
  new HostError("host"),
  new RankingError("rank"),
  new LocalInputError(new Error("issue file")),
])
  test(`a forge read passes a ${failure.constructor.name} on as it is`, async () => {
    const { outage } = setup();
    await assert.rejects(
      outage.read("fill base", () => Promise.reject(failure)),
      (error) => error === failure,
    );
  });

test("a forge read that works ends its backoff", async () => {
  const { outage } = setup();
  await outage.failed("fill base", broken());
  assert.equal(await outage.read("fill base", async () => "base"), "base");
  assert.equal(outage.fillBackingOff(0), false);
});

test("a forge read waits for a rate limit to end", async () => {
  const { outage, pass } = setup();
  void outage.failed("poll #1", refused());
  let asked = false;
  const read = outage.read("fill base", async () => {
    asked = true;
  });
  await pass(15 * MIN - 1);
  assert.equal(asked, false);
  await pass(1);
  await read;
  assert.equal(asked, true);
});

test("not retrying, calls pass straight through and throw their own errors", async () => {
  const { outage } = setup({}, false);
  await outage.failed("fill base", broken());
  void outage.failed("poll #1", refused());
  const failure = broken();
  for (const call of [outage.guarded, outage.read]) {
    const answered = watch(call("fill base", async () => "answer"));
    await turn();
    assert.equal(answered.value, "answer");
    await assert.rejects(
      call("fill base", () => Promise.reject(failure)),
      (error) => error === failure,
    );
  }
});

test("a failure while the forge still answers is not an outage", async () => {
  const { outage } = setup({ probe: host(true).probe });
  assert.equal(await outage.offlineAfter(broken()), false);
  assert.equal(outage.isOffline(), false);
});

test("a failure with nothing to probe is not an outage", async () => {
  const { outage } = setup();
  assert.equal(await outage.offlineAfter(broken()), false);
});

test("offline, every caller shares one wait that probes every 5 minutes until the forge answers", async () => {
  const { state, probe } = host();
  const { outage, pass } = setup({ probe });
  assert.equal(await outage.offlineAfter(broken()), true);
  assert.equal(outage.isOffline(), true);
  state.asked = 0;
  const waits = [watch(outage.waitOnline()), watch(outage.waitOnline())];
  await pass(5 * MIN);
  assert.equal(state.asked, 1);
  assert.deepEqual(
    waits.map((wait) => wait.done),
    [false, false],
  );
  state.up = true;
  await pass(5 * MIN);
  assert.equal(state.asked, 2);
  assert.deepEqual(
    waits.map((wait) => wait.done),
    [true, true],
  );
  assert.equal(outage.isOffline(), false);
});

test("a stop ends the offline wait with the run still offline", async () => {
  const { outage, control, pass } = setup({ probe: host().probe });
  await outage.offlineAfter(broken());
  const wait = watch(outage.waitOnline());
  await pass(MIN);
  control.stop();
  await turn();
  assert.equal(wait.done, true);
  assert.equal(outage.isOffline(), true);
});

test("offline time adds up every outage, one still running included", async () => {
  const { state, probe } = host();
  const { outage, pass } = setup({ probe });
  await outage.offlineAfter(broken());
  await pass(3 * MIN);
  assert.equal(outage.report().offlineMs, 3 * MIN);
  state.up = true;
  void outage.waitOnline();
  await pass(5 * MIN);
  await pass(20 * MIN);
  assert.equal(outage.report().offlineMs, 8 * MIN);
  state.up = false;
  await outage.offlineAfter(broken());
  await pass(2 * MIN);
  assert.equal(outage.report().offlineMs, 10 * MIN);
});

test("the offline span closes when back online, or once when the run ends", async () => {
  const ends: unknown[] = [];
  const timing: Pick<Timing, "span"> = {
    span: () => (more) => void ends.push(more?.result),
  };
  const { state, probe } = host();
  const { outage, pass } = setup({ probe, timing: timing as Timing });
  await outage.offlineAfter(broken());
  state.up = true;
  void outage.waitOnline();
  await pass(5 * MIN);
  outage.end();
  assert.deepEqual(ends, ["online"]);
  state.up = false;
  await outage.offlineAfter(broken());
  outage.end();
  outage.end();
  assert.deepEqual(ends, ["online", "run ended"]);
});

test("a failed read offline starts the pass over without a backoff", async () => {
  const { outage } = setup({ probe: host().probe });
  const failed = new FillReadFailed("fill base", broken());
  assert.equal(await outage.readFailed(failed), "start-over");
  assert.equal(outage.backingOff("fill base"), false);
});

test("a rate-limited read starts the pass over once the sleep ends", async () => {
  const { outage, pass } = setup();
  const answer = watch(
    outage.readFailed(new FillReadFailed("fill base", refused())),
  );
  await pass(15 * MIN - 1);
  assert.equal(answer.done, false);
  await pass(1);
  assert.equal(answer.value, "start-over");
});

test("any other failed read backs off under its own name", async () => {
  const { outage } = setup();
  const failed = new FillReadFailed("fill base", broken());
  assert.equal(await outage.readFailed(failed), "backing-off");
  assert.equal(outage.backingOff("fill base"), true);
});

// An account whose budget never refills by itself: only the signal it is given ends the wait.
const dry: Account = {
  charge: async (_cost, signal, sleep) => {
    await sleep!(60 * MIN, signal);
    return !signal!.aborted;
  },
  cooldown: async () => {},
};

test("a write waiting on the budget outlasts a graceful stop and ends on a forced one", async () => {
  const { limit, control, pass } = limitSetup({ account: dry });
  const paid = watch(limit.pay({ rest: 1 }, true));
  await pass(MIN);
  control.stop();
  await turn();
  assert.equal(paid.done, false);
  control.forceStop();
  await turn();
  assert.equal(paid.value, false);
});

test("a read waiting on the budget ends on a graceful stop", async () => {
  const { limit, control, pass } = limitSetup({ account: dry });
  const paid = watch(limit.pay({ rest: 1 }, false));
  await pass(MIN);
  control.stop();
  await turn();
  assert.equal(paid.value, false);
  assert.equal(limit.report().rateLimitedMs, MIN);
});

test("without a shared account every call is paid for", async () => {
  const { limit } = limitSetup();
  assert.equal(await limit.pay({ rest: 1 }, true), true);
});
