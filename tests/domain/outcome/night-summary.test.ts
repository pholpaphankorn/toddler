import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AccountBudget } from "../../../src/adapters/forge/account-budget.ts";
import { MachineStore } from "../../../src/infrastructure/utils/index.ts";
import {
  NightLog,
  localDay,
  readNight,
  renderLimits,
  renderNight,
} from "../../../src/domain/outcome/index.ts";
import { SessionCap } from "../../../src/orchestration/stage/index.ts";

const store = () =>
  new MachineStore({
    dir: mkdtempSync(join(tmpdir(), "night-")),
    pids: { startTime: async () => "t" },
    pid: 1,
  });
const noon = new Date(2026, 5, 10, 12, 0, 0).getTime();
const DAY = 24 * 3_600_000;

test("a fake run set is summed for the machine and each project, with each wait's reason", async () => {
  const s = store();
  const a = new NightLog(s, "alpha", () => noon);
  const b = new NightLog(s, "beta", () => noon + 1000);
  await a.record({ quotaRead: "claude" });
  await a.record({ quotaRead: "codex" });
  await b.record({ quotaRead: "claude" });
  await a.record({ forge: { rest: 1 } });
  await a.record({ forge: { graphql: 5 } });
  await b.record({ forge: { rest: 2, graphql: 3 } });
  await a.record({ session: "#1 implementer" });
  await b.record({ session: "#2 implementer" });
  await b.record({ session: "#3 verify" });
  for (const reason of [
    "quota back-off",
    "forge budget",
    "session cap",
    "memory pressure",
    "disk floor",
  ] as const)
    await b.record({ wait: reason, what: "x" });
  await a.record({
    cleanup: {
      removed: [{ kind: "sandbox-root", path: "/tmp/a" }],
      needsDecision: [{ kind: "preserved-worktree", path: "/w/1" }],
    },
  });
  // A later pass reports the same kept worktree again.
  await a.record({
    cleanup: {
      removed: [],
      needsDecision: [{ kind: "preserved-worktree", path: "/w/1" }],
    },
  });
  const night = (await readNight(s, noon))!;
  assert.deepEqual(night.machine.quotaReads, { claude: 2, codex: 1 });
  assert.deepEqual(night.projects.alpha.quotaReads, { claude: 1, codex: 1 });
  assert.deepEqual(night.machine.forgeCalls, {
    rest: { calls: 2, cost: 3 },
    graphql: { calls: 2, cost: 8 },
  });
  assert.deepEqual(night.projects.beta.forgeCalls.graphql, {
    calls: 1,
    cost: 3,
  });
  assert.equal(night.machine.sessions, 3);
  assert.equal(night.projects.beta.sessions, 2);
  assert.deepEqual(
    night.machine.waits.map((w) => w.reason),
    [
      "quota back-off",
      "forge budget",
      "session cap",
      "memory pressure",
      "disk floor",
    ],
  );
  assert.equal(night.projects.alpha.waits.length, 0);
  assert.deepEqual(night.machine.cleanup, {
    removed: [{ kind: "sandbox-root", path: "/tmp/a" }],
    kept: [{ kind: "preserved-worktree", path: "/w/1" }],
  });
  const text = renderNight(night, localDay(noon)).join("\n");
  assert.match(text, /beta wait .* disk floor: x/);
  assert.match(text, /alpha cleanup kept preserved-worktree: \/w\/1/);
});

test("the next local day starts a new summary", async () => {
  const s = store();
  await new NightLog(s, "p", () => noon).record({ session: "a" });
  await new NightLog(s, "p", () => noon + DAY).record({ session: "b" });
  assert.equal((await readNight(s, noon))!.machine.sessions, 1);
  assert.equal((await readNight(s, noon + DAY))!.machine.sessions, 1);
  assert.equal(await readNight(s, noon + 2 * DAY), undefined);
  assert.deepEqual(renderNight(undefined, "d"), ["d: nothing recorded yet"]);
});

test("the session cap and the account budget report starts, charges and waits", async () => {
  const s = store();
  const log = new NightLog(s, "p", () => noon);
  const cap = new SessionCap({
    store: s,
    cap: () => 1,
    pollMs: 2,
    onStart: (what) => log.note({ session: what }),
    onWait: (what, wait, detail) => log.note({ wait, what, detail }),
  });
  const first = await cap.acquire("#1");
  const second = cap.acquire("#2");
  await new Promise((r) => setTimeout(r, 30));
  first();
  (await second)();
  const budget = new AccountBudget({
    store: s,
    account: "me",
    caps: { rest: 100, graphql: 100 },
    log: () => {},
    onCharge: (forge) => log.note({ forge }),
  });
  await budget.charge({ graphql: 4 });
  await new Promise((r) => setTimeout(r, 50));
  const n = (await readNight(s, noon))!;
  assert.equal(n.machine.sessions, 2);
  assert.deepEqual(
    n.machine.waits.map((w) => [w.reason, w.what]),
    [["session cap", "#2"]],
  );
  assert.deepEqual(n.machine.forgeCalls.graphql, { calls: 1, cost: 4 });
});

test("the shared limits are listed for doctor", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-limits-"));
  assert.match(renderLimits(dir), /session cap 10; disk floor 10 GB/);
});
