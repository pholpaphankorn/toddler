// Decides when the testing loop is due: a spec whose last issue landed since the last look, or no baseline session yet on the local day.
import type { Issue } from "../issues/index.ts";
import type { State } from "../jobs.ts";
import type { Tracker } from "../tracker/index.ts";

export type TestingDue =
  { reason: "spec"; landed: number[] } | { reason: "baseline" };

const day = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

// `open` is every issue still open; a landed job whose spec has none open finished that spec.
export async function testingDue(
  state: State,
  tracker: Pick<Tracker, "lineage">,
  open: Issue[],
  now: number,
): Promise<TestingDue | undefined> {
  const seen = new Set(state.testedLanded ?? []);
  const fresh = Object.values(state.jobs).filter(
    (job) => job.status === "landed" && job.number > 0 && !seen.has(job.number),
  );
  if (fresh.length && tracker.lineage) {
    const openSpecs = new Set<number>();
    for (const issue of open) {
      const spec = (await tracker.lineage(issue)).spec;
      if (spec !== undefined) openSpecs.add(spec);
    }
    const landed: number[] = [];
    for (const job of fresh) {
      const spec = (
        await tracker.lineage({ number: job.number, title: "", labels: [] })
      ).spec;
      if (spec !== undefined && !openSpecs.has(spec)) landed.push(job.number);
    }
    if (landed.length) return { reason: "spec", landed };
  }
  const last = state.lastBaselineSession;
  if (!last || day(Date.parse(last)) !== day(now))
    return { reason: "baseline" };
  return undefined;
}

// Records that the session for `due` has started, so it is not due again.
export function markSession(state: State, due: TestingDue, now: number): void {
  if (due.reason === "baseline")
    state.lastBaselineSession = new Date(now).toISOString();
  else
    state.testedLanded = [
      ...new Set([...(state.testedLanded ?? []), ...due.landed]),
    ];
}
