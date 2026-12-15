// Owns the run log file and its report on a silent death; leaves the lock and the run itself to other files.
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// Keep lines in memory while the disk is full, then append them when it recovers.
export class RunLog {
  path: string;
  private pending = "";
  constructor(path: string) {
    this.path = path;
  }
  line(text: string) {
    this.pending += `${new Date().toISOString()} ${text}\n`;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, this.pending);
      this.pending = "";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOSPC") throw error;
    }
  }
}

// A previous run that left no "run ended:" line died silently: say so, with its last line.
export function reportSilentDeath(log: RunLog) {
  const dir = dirname(log.path);
  let names: string[];
  try {
    names = readdirSync(dir).filter(
      (n) => /^run-.*\.log$/.test(n) && n !== basename(log.path),
    );
  } catch {
    return;
  }
  const last = names.sort().at(-1);
  if (!last) return;
  const lines = readFileSync(join(dir, last), "utf8")
    .split("\n")
    .filter(Boolean);
  if (lines.some((l) => / run ended: /.test(l))) return;
  const pid = lines.join("\n").match(/ pid (\d+) /)?.[1] ?? "unknown";
  const message = `previous run ${pid} ended without a final line (${last}); last line: ${lines.at(-1) ?? "(empty log)"}`;
  log.line(message);
  console.log(message);
}
