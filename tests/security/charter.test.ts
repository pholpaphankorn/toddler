import test from "node:test";
import assert from "node:assert/strict";
import {
  CHARTER,
  mayReachProvider,
  reviewFlows,
  sendToProvider,
  securityPrompt,
  PrivateVault,
} from "../../src/security/index.ts";

test("charter records every field for each separate data class", () => {
  for (const c of [
    "issue-text",
    "logs",
    "timing-history",
    "session-timestamps",
  ])
    for (const k of ["source", "storage", "retention", "purpose", "leavesMac"])
      assert.ok((CHARTER as any)[c][k], `${c}.${k}`);
});

test("classes without an approved disclosure rule are not sent", async () => {
  let sent = 0;
  for (const c of ["timing-history", "session-timestamps", "nonsense"])
    await assert.rejects(sendToProvider(c as any, async () => sent++));
  await assert.rejects(
    sendToProvider("vulnerability-details", async () => sent++, true),
  );
  assert.equal(sent, 0);
  await sendToProvider("issue-text", async () => sent++);
  assert.equal(sent, 1);
});

test("vulnerability details stay out even with approval while the charter forbids", () => {
  assert.equal(mayReachProvider("vulnerability-details", true), false);
});

test("flow review reports mismatches by class only", () => {
  assert.deepEqual(
    reviewFlows([
      { cls: "timing-history", toProvider: true },
      { cls: "issue-text", toProvider: true },
      { cls: "mystery", toProvider: false },
    ]).map((m) => m.split(":")[0]),
    ["timing-history", "mystery"],
  );
});

test("the real security pass refuses a prompt carrying a forbidden class", async () => {
  const { securityPass } = await import("../../src/security/index.ts");
  let called = 0;
  const deps: any = {
    state: {},
    scan: async () => ({
      alerts: [
        {
          scanner: "s",
          rule: "r",
          file: "f",
          symbol: "y",
          message: "x",
          published: true,
        },
      ],
      failed: [],
    }),
    commit: "c",
    changed: [],
    sensitive: [],
    now: 1,
    vault: new PrivateVault(),
    to: {},
    agent: async () => (called++, ""),
    verify: async () => false,
    classes: ["timing-history"],
  };
  await assert.rejects(securityPass(deps), /timing-history/);
  assert.equal(called, 0);
});

test("threat-model prompt carries the charter", () => {
  const p = securityPrompt({ reason: "weekly" } as any, new PrivateVault());
  assert.match(p, /privacy charter/);
  assert.match(p, /timing-history: sent to providers no/);
});
