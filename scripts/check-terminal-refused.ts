// By hand, on a Mac, for issue 310's refused-permission case. Run it in a Terminal tab:
// macOS asks whether a helper app may control Terminal; click Don't Allow. The helper then
// runs toddler's notifyTerminal at both moments (a run ends, an issue newly needs attention)
// and this prints what toddler logged and whether it carried on. Exits 0 only when macOS
// refused at both moments, the refusal is in the log both times and the run carried on.
//
// macOS lets Terminal control Terminal without asking, so a run started straight from a
// Terminal tab is never refused and Privacy & Security has no switch to refuse it. macOS
// refuses on behalf of the app responsible for the run, so the moments run inside a scratch
// helper app of their own, whose permission the person refuses. The helper is deleted and its
// permission record reset at the end, leaving no setting changed.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { notifyTerminal } from "../src/adapters/terminal/index.ts";

const moments = ["a run ends", "an issue is newly marked as needing attention"];
const self = fileURLToPath(import.meta.url);
const helperName = "toddler refused-permission check";
const helperId = "dev.toddler.check-refused-permission";
const lsregister =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

const run = (program: string, args: string[], timeout = 30_000) =>
  spawnSync(program, args, {
    encoding: "utf8",
    cwd: new URL("..", import.meta.url),
    timeout,
  });
const read = (program: string, args: string[]) => {
  const result = run(program, args);
  return result.status === 0 ? result.stdout.trim() : "unknown";
};

if (process.argv[2] === "--moments") {
  for (const moment of moments) {
    await notifyTerminal((message) => console.log(`log: ${message}`));
    console.log(`sent: ${moment}`);
  }
  console.log("carried on");
  process.exit(0);
}

if (process.argv[2] === "--helper") {
  // Waits for the person's answer before the moments, whose calls give up after 5 seconds and
  // would otherwise run while macOS's question is still on screen. Counting windows sends
  // Terminal an Apple event; asking for its name would not, since AppleScript answers that
  // itself.
  const ask = run(
    "osascript",
    [
      "-e",
      "with timeout of 300 seconds",
      "-e",
      'tell application "Terminal" to count windows',
      "-e",
      "end timeout",
    ],
    330_000,
  );
  // script(1) gives the moments a pseudo-terminal, as toddler needs a controlling terminal to
  // ring and to look up its tab; the bell it writes comes back as output.
  const momentsRun = spawnSync(
    "/usr/bin/script",
    ["-q", "/dev/null", process.execPath, self, "--moments"],
    {
      encoding: "utf8",
      env: { ...process.env, TERM_PROGRAM: "Apple_Terminal" },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
    },
  );
  writeFileSync(
    process.argv[3],
    JSON.stringify({
      ask: { status: ask.status, stderr: ask.stderr?.trim() ?? "" },
      status: momentsRun.status,
      output: momentsRun.stdout ?? "",
    }),
  );
  process.exit(0);
}

if (process.platform !== "darwin") {
  console.log("This check needs macOS.");
  process.exit(1);
}

console.log(`toddler commit: ${read("git", ["rev-parse", "--short", "HEAD"])}`);
console.log(`macOS: ${read("sw_vers", ["-productVersion"])}`);
console.log(
  `Terminal.app version: ${read("defaults", ["read", "/System/Applications/Utilities/Terminal.app/Contents/Info", "CFBundleShortVersionString"])}`,
);
console.log(`TERM_PROGRAM: ${process.env.TERM_PROGRAM ?? "(unset)"}`);
console.log("");

const shellWord = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
// LaunchServices does not look up apps under the temporary folder, and tccutil needs it to
// find the helper by its bundle identifier.
const scratch = mkdtempSync(
  join(homedir(), "Library", "Caches", "toddler-refused-"),
);
const app = join(scratch, `${helperName}.app`);
const helper = join(scratch, "helper.sh");
const resultFile = join(scratch, "result.json");
let result:
  | {
      ask: { status: number | null; stderr: string };
      status: number | null;
      output: string;
    }
  | undefined;
let built = false;
try {
  writeFileSync(
    helper,
    [
      "#!/bin/sh",
      `export PATH=${shellWord(process.env.PATH ?? "/usr/bin:/bin")}`,
      `exec ${shellWord(process.execPath)} ${shellWord(self)} --helper ${shellWord(resultFile)}`,
      "",
    ].join("\n"),
  );
  chmodSync(helper, 0o755);
  // An applet made by osacompile has no bundle identifier, and tccutil resets a permission
  // record only by one, so the helper gets one and is signed again for it (ad hoc, no key).
  const steps: [string, string[]][] = [
    [
      "osacompile",
      [
        "-o",
        app,
        "-e",
        "try",
        "-e",
        `do shell script quoted form of ${JSON.stringify(helper)}`,
        "-e",
        "end try",
      ],
    ],
    [
      "plutil",
      [
        "-insert",
        "CFBundleIdentifier",
        "-string",
        helperId,
        join(app, "Contents", "Info.plist"),
      ],
    ],
    ["codesign", ["--force", "--sign", "-", "--identifier", helperId, app]],
    [lsregister, ["-f", app]],
  ];
  for (const [program, args] of steps) {
    const step = run(program, args);
    if (step.status !== 0)
      throw new Error(
        `${program} failed: ${(step.stderr || step.stdout).trim()}`,
      );
  }
  built = true;

  console.log(
    `macOS will ask whether "${helperName}" may control Terminal. Click Don't Allow.`,
  );
  const opened = run("open", ["-W", "-n", app], 420_000);
  if (opened.status !== 0)
    throw new Error(`open failed: ${opened.stderr.trim()}`);
  if (existsSync(resultFile))
    result = JSON.parse(readFileSync(resultFile, "utf8"));
} catch (error) {
  console.log(`The check could not run: ${(error as Error).message}`);
} finally {
  if (built) {
    const reset = run("tccutil", ["reset", "AppleEvents", helperId]);
    console.log(
      reset.status === 0
        ? `Reset the helper's permission record (${helperId}).`
        : `Could not reset the helper's permission record: ${reset.stderr.trim()}`,
    );
    run(lsregister, ["-u", app]);
  }
  rmSync(scratch, { recursive: true, force: true });
}
console.log("");
if (!result) {
  console.log("Result: NOT RUN (the helper wrote no result).");
  process.exit(1);
}

// script(1) echoes the end of its empty input as a literal ^D before the moments' output.
const lines = result.output
  .replaceAll("\x07", "")
  .replaceAll("^D", "")
  .replaceAll("\b", "")
  .split(/\r?\n/)
  .filter(Boolean);
const bells = result.output.split("\x07").length - 1;
const refusals = lines.filter(
  (line) => line.startsWith("log: ") && /\(-1743\)/.test(line),
);
const carriedOn = result.status === 0 && lines.includes("carried on");
console.log(
  `macOS's answer to the helper: ${result.ask.status === 0 ? "allowed" : result.ask.stderr || `no answer (exit ${result.ask.status})`}`,
);
if (result.ask.status !== 0 && !/\(-1743\)/.test(result.ask.stderr))
  console.log(
    "If macOS's question is still on screen, click Don't Allow, then run the check again.",
  );
console.log("What toddler logged:");
for (const line of lines) console.log(`  ${line}`);
console.log("");
console.log("Result:");
console.log(`  bell written: ${bells} of ${moments.length} moments`);
console.log(
  `  refusal in the run's log: ${refusals.length} of ${moments.length} moments`,
);
console.log(`  run carried on: ${carriedOn ? "yes" : "no"}`);
if (
  refusals.length === moments.length &&
  carriedOn &&
  bells === moments.length
) {
  console.log(
    "  PASS: macOS refused control of Terminal, the run logged it at both moments and carried on.",
  );
  process.exit(0);
}
console.log(
  refusals.length === moments.length
    ? "  FAIL: the refusal was logged, but the run did not carry on or did not ring once per moment."
    : "  NOT REFUSED: macOS did not refuse at both moments, so the refused case did not happen.",
);
process.exit(1);
