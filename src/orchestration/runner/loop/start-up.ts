// Owns starting up a run: telling the parts it begins, cleaning up, taking over what an earlier run left and the first plan. Leaves how each is done to its part.
import type { LoopRun } from "./record.ts";

export async function startUp(
  { outage, workspace, backlog, planning, issues }: LoopRun,
  baseBranch: string,
  swept: boolean,
): Promise<void> {
  backlog.begin(baseBranch);
  issues.begin();
  outage.begin();
  await workspace.begin(swept);
  await backlog.resume();
  await planning.planFirst();
}
