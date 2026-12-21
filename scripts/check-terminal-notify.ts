// By hand, on a Mac, in the terminal under test (Terminal or iTerm): rings the bell and brings
// this window and tab to the front at the two moments toddler uses, for issue 310. Run it from
// the terminal, then switch to another window or tab before each step, and watch whether the
// bell rings once and this tab comes forward. Calls the same notifyTerminal toddler calls; no
// model, no sign-in, no run is started.
import { execFileSync } from "node:child_process";
import { notifyTerminal } from "../src/adapters/terminal/index.ts";

const delay = (seconds: number) =>
  new Promise((resolve) => setTimeout(resolve, seconds * 1000));

const version = (command: () => string) => {
  try {
    return command();
  } catch {
    return "unknown";
  }
};

const checkout = version(() =>
  execFileSync("git", ["rev-parse", "--short", "HEAD"], {
    encoding: "utf8",
    cwd: new URL("..", import.meta.url),
  }).trim(),
);
const macos = version(() =>
  execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim(),
);
const terminalApp = version(() =>
  execFileSync(
    "defaults",
    [
      "read",
      "/System/Applications/Utilities/Terminal.app/Contents/Info",
      "CFBundleShortVersionString",
    ],
    { encoding: "utf8" },
  ).trim(),
);

console.log(`toddler commit: ${checkout}`);
console.log(`macOS: ${macos}`);
console.log(`TERM_PROGRAM: ${process.env.TERM_PROGRAM ?? "(unset)"}`);
console.log(`Terminal.app version: ${terminalApp}`);
console.log("");
console.log(
  "Switch to another window or tab now. Step 1 starts in 10 seconds.",
);
await delay(10);

console.log(
  "Step 1: a run ends. Expect one bell and this window and tab in front.",
);
await notifyTerminal((message) => console.log(`log: ${message}`));
console.log("Step 1 sent.");
console.log("");
console.log(
  "Switch to another window or tab again. Step 2 starts in 10 seconds.",
);
await delay(10);

console.log(
  "Step 2: an issue is newly marked as needing attention. Expect one bell and this window and tab in front.",
);
await notifyTerminal((message) => console.log(`log: ${message}`));
console.log("Step 2 sent.");
console.log("");
console.log(
  "Done. Each step should have rung once and brought this tab forward.",
);
