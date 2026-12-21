// Owns the locked, shared base fetch; leaves what is done with the fetched base to other files.
import { stat, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { type Command } from "../../infrastructure/utils/index.ts";
import { errorText } from "./errors.ts";

// One base fetch at a time per repo and branch: a caller asking while one is in flight shares its result.
const fetching = new Map<string, Promise<void>>();
export const fetchTiming = {
  retryMs: 3_000,
  giveUpMs: 60_000,
  staleLockMs: 10 * 60_000,
  sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
};
// A ref lock held by someone else (an IDE fetch) is waited out for up to 1 min; one over 10 min old is a killed git's, and deleted. Any other failure is thrown for the run's own retry policy.
// git 2.52 and 2.53 report a held lock only as "fetching ref <ref> failed: reference already exists", naming no lock file, so `lockOf` asks git where that ref's lock lives. Other gits say "cannot lock ref ... Unable to create '<lock>'".
async function fetchLocked(
  run: () => Promise<string>,
  lockOf: (ref: string) => Promise<string>,
): Promise<void> {
  const started = Date.now();
  for (;;) {
    try {
      await run();
      return;
    } catch (error) {
      const text = errorText(error);
      const ref = text.match(
        /fetching ref (\S+) failed: reference already exists/,
      )?.[1];
      if (!ref && !/cannot lock ref/i.test(text)) throw error;
      const lock = ref
        ? await lockOf(ref)
        : text.match(/Unable to create '([^']+\.lock)'/)?.[1];
      if (lock) {
        const age = await stat(lock).then(
          (info) => Date.now() - info.mtimeMs,
          () => undefined,
        );
        if (age !== undefined && age > fetchTiming.staleLockMs) {
          await rm(lock, { force: true });
          continue;
        }
      }
      if (Date.now() - started >= fetchTiming.giveUpMs) throw error;
      await fetchTiming.sleep(fetchTiming.retryMs);
    }
  }
}
export function fetchBase(
  root: string,
  remote: string,
  branch: string,
  run: Command,
): Promise<void> {
  const key = `${root}\0${remote}\0${branch}`;
  let pending = fetching.get(key);
  if (!pending) {
    pending = fetchLocked(
      () => run("git", ["fetch", remote, branch], { cwd: root }),
      async (ref) =>
        resolve(
          root,
          await run("git", ["rev-parse", "--git-path", `${ref}.lock`], {
            cwd: root,
          }),
        ),
    ).finally(() => fetching.delete(key));
    fetching.set(key, pending);
  }
  return pending;
}
