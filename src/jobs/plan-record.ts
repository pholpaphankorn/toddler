// Owns the shape of a saved plan: its entries, the format repairs it carries and the plan itself; leaves making a plan to the planning stage and saving state to jobs/index.ts.
// A correction the role proposes. Only the issue label and an append-only body change can be applied.
export interface Repair {
  issue: number;
  body?: string;
  addLabels?: string[];
}

export interface PlanEntry {
  issue: number;
  priority: number;
  dependencies: number[];
  parallelSafe: boolean;
  // Why it may run beside other issues: required when parallelSafe. Evidence of no conflict, not just different file names.
  parallelBasis?: string;
  reason: string;
  // An estimate, not a promise; say so in the text.
  estimate?: string;
  // What the estimate rests on (e.g. "similar"), when known.
  estimateBasis?: string;
}
export interface Plan {
  order: PlanEntry[];
  // Format corrections the role proposes; the host applies only the safe ones.
  repairs?: Repair[];
}
