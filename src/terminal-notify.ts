import { execFile } from "node:child_process";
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
    const focus = (tty: string) => {
      execFile(
        options.osascript ?? "osascript",
        [
          "-e",
          terminal === "Apple_Terminal" ? terminalScript : itermScript,
          tty,
        ],
        { timeout: 5000 },
        (error, _stdout, stderr) => {
          if (error)
            log(`terminal notification: ${stderr.trim() || error.message}`);
        },
      );
    };
    if (options.tty) focus(options.tty);
    else
      execFile(
        "ps",
        ["-o", "tty=", "-p", String(process.pid)],
        { timeout: 5000 },
        (error, stdout, stderr) => {
          const tty = stdout.trim();
          if (error || !tty || tty === "??" || tty === "?") {
            log(
              `terminal notification: cannot identify terminal: ${stderr.trim() || error?.message || "no controlling terminal"}`,
            );
            return;
          }
          focus(tty.startsWith("/dev/") ? tty : `/dev/${tty}`);
        },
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
