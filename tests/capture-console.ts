export type ConsoleMethod = "log" | "error" | "warn";

export type Captured<T> =
  T extends Promise<infer U>
    ? Promise<{ result: U; lines: string[] }>
    : { result: T; lines: string[] };

// Replaces one console method and records each call's arguments, joined with spaces, as a line. Call restore() to
// put the original back; a test that captures inside its own body restores it in a finally.
export function captureConsole(method: ConsoleMethod = "log"): {
  lines: string[];
  restore(): void;
} {
  const original = console[method];
  const lines: string[] = [];
  console[method] = (...args: unknown[]) => void lines.push(args.join(" "));
  return {
    lines,
    restore() {
      console[method] = original;
    },
  };
}

// Runs an action with the console captured and always restores it, whether the action returns, throws or rejects.
// A sync action gives its result at once; an async one gives a promise of it.
export function withConsole<T>(
  method: ConsoleMethod,
  run: () => T,
): Captured<T> {
  const capture = captureConsole(method);
  let outcome: T;
  try {
    outcome = run();
  } catch (error) {
    capture.restore();
    throw error;
  }
  if (outcome instanceof Promise) {
    return outcome
      .then((result) => ({ result, lines: capture.lines }))
      .finally(() => capture.restore()) as Captured<T>;
  }
  capture.restore();
  return { result: outcome, lines: capture.lines } as Captured<T>;
}
