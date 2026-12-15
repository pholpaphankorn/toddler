import { spawnSync } from "node:child_process";

// Tests that start a real Bubblewrap sandbox skip off Linux, or where bwrap
// cannot start (CI allows user namespaces first), and say why.
export const bubblewrapSkip: string | false = (() => {
  if (process.platform !== "linux") return "Bubblewrap runs only on Linux";
  const r = spawnSync("bwrap", [
    "--unshare-user",
    "--ro-bind",
    "/",
    "/",
    "true",
  ]);
  if (r.status === 0) return false;
  // CI allows user namespaces first; a silent skip there would hide a broken step.
  if (process.env.CI)
    throw new Error("bwrap cannot start a sandbox on this Linux CI runner");
  return "bwrap cannot start a sandbox here";
})();
