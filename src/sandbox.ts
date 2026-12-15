import type { MountConfig } from "@ai-hero/sandcastle";

// toddler's sandbox by platform: Seatbelt on macOS, Bubblewrap on Linux and
// WSL2. Both throw when unavailable; neither falls back to running unsandboxed.
export const sandboxName = (platform: string = process.platform) =>
  platform === "darwin" ? "Seatbelt" : "Bubblewrap";

type Options = {
  mounts?: readonly MountConfig[];
  env?: Record<string, string>;
};

// The provider for this platform. Throws with Sandcastle's message, which
// names the fix command, when the sandbox cannot start.
export async function sandboxProvider(
  options: Options = {},
  platform: string = process.platform,
) {
  if (platform === "darwin") {
    const { seatbelt } = await import("@ai-hero/sandcastle/sandboxes/seatbelt");
    return seatbelt(options);
  }
  const { bwrap } = await import("@ai-hero/sandcastle/sandboxes/bwrap");
  return bwrap(options);
}

// Doctor's sandbox row.
export async function checkSandbox(platform: string = process.platform) {
  await sandboxProvider({}, platform);
  return `${sandboxName(platform)} available (never falls back to unsandboxed execution)`;
}

// Prefixes of the private roots each sandbox leaves in the temp folder.
export const sandboxRootPrefixes = [
  "sandcastle-seatbelt-",
  "sandcastle-bwrap-",
];
export const isSandboxRoot = (name: string) =>
  sandboxRootPrefixes.some((p) => name.startsWith(p));
