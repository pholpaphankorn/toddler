import { seatbelt } from "@ai-hero/sandcastle/sandboxes/seatbelt";

// Toddler's verify runs inside Seatbelt, and macOS refuses to nest it, so
// tests that start a real sandbox skip there and run only when `npm test`
// runs on the host.
export const seatbeltSkip: string | false = (() => {
  try {
    seatbelt();
    return false;
  } catch (error) {
    if ((error as { _tag?: string })._tag !== "NativeSandboxUnavailableError")
      throw error;
    return (error as Error).message;
  }
})();
