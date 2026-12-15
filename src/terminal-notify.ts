import { spawnSync } from "node:child_process";
import { closeSync, constants, openSync, writeSync } from "node:fs";

const terminalScript = `on run argv
  set targetTTY to item 1 of argv
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is targetTTY then
          set selected tab of w to t
          set index of w to 1
          activate
          return
        end if
      end repeat
    end repeat
    error "Terminal tab not found for " & targetTTY
  end tell
end run`;

const itermScript = `on run argv
  set targetTTY to item 1 of argv
  tell application "iTerm"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if tty of s is targetTTY then
            select t
            select s
            set index of w to 1
            activate
            return
          end if
        end repeat
      end repeat
    end repeat
    error "iTerm tab not found for " & targetTTY
  end tell
end run`;

type Options = {
  device?: string;
  tty?: string;
  platform?: string;
  terminal?: string;
  osascript?: string;
};

export function notifyTerminal(
  log: (message: string) => void,
  options: Options = {},
) {
  let fd: number;
  try {
    fd = openSync(options.device ?? "/dev/tty", constants.O_RDWR);
  } catch (error) {
    if (
      !["ENXIO", "ENODEV", "ENOENT"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      log(`terminal notification: ${(error as Error).message}`);
    return;
  }
  try {
    const state = spawnSync("ps", ["-o", "state=", "-p", String(process.pid)], {
      encoding: "utf8",
      timeout: 5000,
    });
    if (state.error || state.status !== 0) {
      log(
        `terminal notification: cannot determine foreground job: ${state.error?.message ?? (state.stderr.trim() || `ps exited ${state.status}`)}`,
      );
      return;
    }
    if (!state.stdout.includes("+")) return;
    try {
      writeSync(fd, "\x07");
    } catch (error) {
      log(`terminal bell: ${(error as Error).message}`);
    }
    const terminal = options.terminal ?? process.env.TERM_PROGRAM;
    if (
      (options.platform ?? process.platform) !== "darwin" ||
      !["Apple_Terminal", "iTerm.app"].includes(terminal ?? "")
    )
      return;
    const ttyResult = options.tty
      ? undefined
      : spawnSync("tty", [], {
          stdio: [fd, "pipe", "pipe"],
          encoding: "utf8",
          timeout: 5000,
        });
    const tty = options.tty ?? ttyResult?.stdout?.trim();
    if (!tty || ttyResult?.status)
      throw new Error(
        `cannot identify terminal: ${ttyResult?.error?.message ?? ttyResult?.stderr?.trim() ?? "tty failed"}`,
      );
    const result = spawnSync(
      options.osascript ?? "osascript",
      ["-e", terminal === "Apple_Terminal" ? terminalScript : itermScript, tty],
      { encoding: "utf8", timeout: 5000 },
    );
    if (result.error || result.status !== 0)
      throw new Error(
        result.error?.message ??
          (result.stderr.trim() || `osascript exited ${result.status}`),
      );
  } catch (error) {
    log(`terminal notification: ${(error as Error).message}`);
  } finally {
    try {
      closeSync(fd);
    } catch (error) {
      log(`terminal notification: ${(error as Error).message}`);
    }
  }
}
