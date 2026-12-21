import { bubblewrapSkip } from "./bubblewrap.ts";
import { seatbeltSkip } from "./seatbelt.ts";

// The sandbox toddler uses on this platform, for tests that start a real one:
// Seatbelt on macOS, Bubblewrap elsewhere. Skip says why one cannot start.
export const sandboxSkip: string | false =
  process.platform === "darwin" ? seatbeltSkip : bubblewrapSkip;

// Only call when sandboxSkip is false.
export async function nativeSandbox(options: Record<string, unknown> = {}) {
  const { sandboxProvider } =
    await import("../src/infrastructure/sandbox/index.ts");
  return sandboxProvider(options);
}
