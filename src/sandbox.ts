// Owns choosing Seatbelt or Bubblewrap, the secret-free setup and doctor's sandbox row. Leaves what runs inside the sandbox to other files.
import {
  createBindMountSandboxProvider,
  type BindMountSandboxProviderConfig,
  type MountConfig,
} from "@ai-hero/sandcastle";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  return keepEnvOffCommandLine(
    bwrap(options) as unknown as BindMountSandboxProviderConfig,
  );
}

// Bubblewrap's private root per worktree, for the agent sweep: inside the
// sandbox $TMPDIR is /tmp, so the root is only known from the host side.
const privateRoots = new Map<string, string>();
export const bwrapRootOf = (worktreePath: string) =>
  privateRoots.get(worktreePath);

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
// Bubblewrap sets these after the env, so the file must not override them.
export const sandboxOwnedEnvironmentKeys = new Set(["PATH", "HOME", "TMPDIR"]);

// Sandcastle gives bwrap every env value as `--setenv KEY VALUE`, which shows
// in the process listing, and that env holds every key the project's
// .sandcastle/.env declares. Instead the env goes into a private 0600 file in
// the sandbox's home, and each command sources it, so no value is on a
// command line.
function keepEnvOffCommandLine(base: BindMountSandboxProviderConfig) {
  return createBindMountSandboxProvider({
    ...base,
    create: async (options) => {
      const handle = await base.create({ ...options, env: {} });
      const entries = Object.entries(options.env ?? {}).filter(
        ([key]) => !sandboxOwnedEnvironmentKeys.has(key),
      );
      const name = `.toddler-env-${randomBytes(8).toString("hex")}`;
      const staging = mkdtempSync(join(tmpdir(), "toddler-env-"));
      try {
        const file = join(staging, name);
        writeFileSync(
          file,
          entries
            .map(([key, value]) => `export ${key}=${shellQuote(value)}\n`)
            .join(""),
          { mode: 0o600 },
        );
        await handle.copyFileIn(file, `/home/agent/${name}`);
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
      const root = findPrivateRoot(name);
      if (root) privateRoots.set(handle.worktreePath, root);
      return {
        ...handle,
        exec: (command, opts) =>
          handle.exec(
            `[ -r /home/agent/${name} ] && . /home/agent/${name}; ${command}`,
            opts,
          ),
        close: async () => {
          privateRoots.delete(handle.worktreePath);
          return handle.close();
        },
      };
    },
  });
}

// The private root whose home holds `name`; names are random per sandbox.
function findPrivateRoot(name: string): string | undefined {
  const base = tmpdir();
  for (const entry of readdirSync(base))
    if (
      entry.startsWith("sandcastle-bwrap-") &&
      existsSync(join(base, entry, "home", name))
    )
      return join(base, entry);
  return undefined;
}

// Doctor's sandbox row.
export const dockerSandboxFix =
  "In a container, restart it with: docker run --security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined (see docs/docker.md). On Ubuntu 24.04+ hosts also run on the host: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 (apparmor_parser inside the container cannot help)";

export async function checkSandbox(
  platform: string = process.platform,
  inContainer: boolean = existsSync("/.dockerenv"),
) {
  try {
    await sandboxProvider({}, platform);
    // Sandcastle's probe skips --proc, which real runs mount and which a
    // container without systempaths=unconfined refuses.
    if (platform === "linux" && platform === process.platform) {
      const r = spawnSync("bwrap", [
        "--unshare-user",
        "--unshare-pid",
        "--ro-bind",
        "/",
        "/",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "true",
      ]);
      if (r.status !== 0)
        throw new Error(
          `bwrap cannot mount /proc: ${String(r.stderr ?? r.error).trim()}`,
        );
    }
  } catch (e) {
    if (!inContainer) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`${msg}\n${dockerSandboxFix}`);
  }
  return `${sandboxName(platform)} available (never falls back to unsandboxed execution)`;
}

// Prefixes of the private roots each sandbox leaves in the temp folder.
export const sandboxRootPrefixes = [
  "sandcastle-seatbelt-",
  "sandcastle-bwrap-",
];
export const isSandboxRoot = (name: string) =>
  sandboxRootPrefixes.some((p) => name.startsWith(p));
