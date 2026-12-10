import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { GitHubForge, fetchTiming } from "../src/forge.ts";
import { defaults, type Config } from "../src/config.ts";
import { command } from "../src/process.ts";
import { landingRepo } from "./landing-repo.ts";

const config = { ...defaults, repository: "o/r", remote: "origin" } as Config;
const gh = async () => JSON.stringify({ defaultBranchRef: { name: "main" } });

// A real repo whose remote is one commit ahead of origin/main, with origin/main's lock held.
function locked() {
  const repo = landingRepo();
  repo.commit("main", "more");
  repo.git("push", "-q", "origin", "main");
  repo.git("update-ref", "refs/remotes/origin/main", "HEAD~1");
  const lock = join(repo.root, ".git/refs/remotes/origin/main.lock");
  writeFileSync(lock, "");
  return { repo, lock, forge: new GitHubForge(repo.root, config, command, gh) };
}

test("fill and landing asking at once share one base fetch", async () => {
  const fetches: string[][] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const git = async (_: string, args: string[] = []) => {
    fetches.push(args);
    await gate;
    return "";
  };
  const forge = new GitHubForge("/repo", config, git, gh);
  const both = Promise.all([forge.base("main"), forge.base("main")]);
  release();
  const [a, b] = await both;
  assert.deepEqual(a, b);
  assert.equal(fetches.length, 1);
  await forge.base("main");
  assert.equal(fetches.length, 2, "a later ask fetches again");
});

test("a fresh lock held by someone else is waited out", async () => {
  const { repo, lock, forge } = locked();
  const sleep = fetchTiming.sleep;
  let sleeps = 0;
  fetchTiming.sleep = async () => {
    sleeps++;
    rmSync(lock); // the other git finishes
  };
  try {
    await forge.base("main");
  } finally {
    fetchTiming.sleep = sleep;
  }
  assert.equal(sleeps, 1);
  assert.equal(
    repo.git("rev-parse", "origin/main"),
    repo.git("rev-parse", "main"),
  );
});

test("a lock over 10 minutes old is deleted and the fetch succeeds", async () => {
  const { repo, lock, forge } = locked();
  const old = new Date(Date.now() - 11 * 60_000);
  utimesSync(lock, old, old);
  await forge.base("main");
  assert.equal(existsSync(lock), false);
  assert.equal(
    repo.git("rev-parse", "origin/main"),
    repo.git("rev-parse", "main"),
  );
});

test("a lock that stays fresh stops waiting after the limit", async () => {
  const { forge } = locked();
  const { sleep, giveUpMs } = fetchTiming;
  fetchTiming.sleep = async () => {};
  fetchTiming.giveUpMs = 0;
  try {
    await assert.rejects(forge.base("main"), /cannot lock ref/);
  } finally {
    Object.assign(fetchTiming, { sleep, giveUpMs });
  }
});
