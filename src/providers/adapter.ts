// Owns the LimitSignal type a provider adapter reports; leaves the adapters themselves and their shared helpers to other files.
export interface LimitSignal {
  type?: string;
  resetsAt?: number;
}
