// Owns notifying Terminal and iTerm. Leaves when to notify to other files.
import { execFile } from "node:child_process";
import { closeSync, constants, openSync, writeSync } from "node:fs";
import { promisify } from "node:util";

const exec = promisify(execFile);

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
  signal?: AbortSignal;
};

export async function notifyTerminal(
  log: (message: string) => void,
  options: Options = {},
) {
  let fd: number;
  try {
    fd = openSync(options.device ?? "/dev/tty", constants.O_RDWR);
  } catch (error) {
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
    const focus = async (tty: string) => {
      await exec(
        options.osascript ?? "osascript",
        [
          "-e",
          terminal === "Apple_Terminal" ? terminalScript : itermScript,
          tty,
        ],
        { timeout: 5000, signal: options.signal },
      );
    };
    if (options.tty) await focus(options.tty);
    else {
      const { stdout } = await exec(
        "ps",
        ["-o", "tty=", "-p", String(process.pid)],
        { timeout: 5000, signal: options.signal },
      );
      const tty = stdout.trim();
      if (!tty || tty === "??" || tty === "?") {
        log(
          "terminal notification: cannot identify terminal: no controlling terminal",
        );
        return;
      }
      await focus(tty.startsWith("/dev/") ? tty : `/dev/${tty}`);
    }
  } catch (error) {
    if (options.signal?.aborted) return;
    log(
      `terminal notification: ${(error as { stderr?: string }).stderr?.trim() || (error as Error).message}`,
    );
  } finally {
    try {
      closeSync(fd);
    } catch (error) {
      log(`terminal notification: ${(error as Error).message}`);
    }
  }
}
