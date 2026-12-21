// Spec 11's two done-means lines, as tests: provider-name comparisons stay in provider adapters, while forge and tracker setting comparisons stay in config, the kit, the forge and the tracker. A made-up third provider is covered in tests/adapters/providers/facts.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { repo, sources } from "./source.ts";

const src = resolve(repo, "src");
const comparisons = (file: string, pattern: RegExp) => {
  const found: string[] = [];
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, index) => {
      if (pattern.test(line)) found.push(`${relative(src, file)}:${index + 1}`);
    });
  return found;
};

// `toddler login codex` and `toddler logout codex` name the one provider their command signs in; that is the command line's grammar, not a provider fact.
const provider =
  /(?:===|!==)\s*["'](?:codex|claude)["']|["'](?:codex|claude)["']\s*(?:===|!==)/;
const providerGrammar = ["entry/cli/index.ts"];

test("no provider-name comparison outside src/adapters/providers, except the command line's grammar", () => {
  const found = sources(src)
    .filter(
      (file) => !relative(src, file).startsWith(`adapters/providers${sep}`),
    )
    .flatMap((file) => comparisons(file, provider))
    .filter(
      (hit) => !providerGrammar.some((allowed) => hit.startsWith(allowed)),
    );
  assert.deepEqual(found, []);
});

// A forge or tracker setting, as the config names it.
const setting =
  /\b(?:forge|issues)\s*(?:===|!==)\s*["'](?:github|gitlab|none|forge|files)["']/;
// Folders that own forge and tracker settings: config and the kit read them, and the forge and tracker answer them.
const owners = [
  "domain/config/",
  "adapters/kit/",
  "adapters/forge/",
  "adapters/tracker/",
];

test("no forge or tracker setting comparison outside config, the kit, the forge and the tracker", () => {
  const found = sources(src)
    .filter(
      (file) =>
        !owners.some((folder) => relative(src, file).startsWith(folder)),
    )
    .flatMap((file) => comparisons(file, setting));
  assert.deepEqual(found, []);
});
