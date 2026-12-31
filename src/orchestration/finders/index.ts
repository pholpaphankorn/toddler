// Owns the finders' public surface: the Finders the run builds, the reserve the fill keeps, the stand-in for a running finder, the security pass, and the testing role's cadence and prompt. Leaves each role's steps to its own file here.
export {
  Finders,
  defaultRoles,
  fillReserveMinutes,
  type RoleList,
} from "./finders.ts";
export { FINDER_ISSUE } from "./frame.ts";
export type {
  FinderParts,
  FinderRole,
  RoleHost,
  SessionSpec,
  Track,
} from "./contract.ts";
export {
  securityDecide,
  securityPass,
  securityRole,
  type SecurityScan,
  type PassDeps,
  type PassResult,
  type RedTeamDue,
  type SecurityPick,
  type SecuritySession,
} from "./security.ts";
export { liveTest } from "./live-test.ts";
export { markSession, testingDue, type TestingDue } from "./testing-cadence.ts";
export {
  REPRODUCE_THEN_PASS,
  charters,
  checkTestingRules,
  finderPrompt,
  parseCharter,
  type Charter,
} from "./testing-prompt.ts";
