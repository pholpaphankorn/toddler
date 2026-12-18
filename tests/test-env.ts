import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
// Preloaded by `npm test` (--import) before any test file. Drops the commit identity the shell may export, so a test repository's own git config names its commits and a test never depends on who runs it.
for (const name of [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
]) {
  delete process.env[name];
}

// The suite's zone and home folder, set once for every test: dates print the same in every zone, and no test reads the
// developer's real ~/.codex, ~/.claude or ~/.agents. The home folder sits in the checkout's ignored node_modules/.cache
// and goes when the test process exits.
process.env.TZ = "UTC";
const cache = fileURLToPath(
  new URL("../node_modules/.cache/", import.meta.url),
);
mkdirSync(cache, { recursive: true });
const home = mkdtempSync(join(cache, "test-home-"));
process.env.HOME = home;
process.once("exit", () => rmSync(home, { recursive: true, force: true }));
