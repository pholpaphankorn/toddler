// Owns reading the flags of `toddler run` and `toddler plan` from the command line, in one place. Leaves what each flag does to wiring.ts and the two commands, and the loop names to config/loops.ts.
import { loopFlags } from "../../domain/config/index.ts";

export interface Flags {
  // Every --loop name as written; the wiring refuses an unknown one.
  loops: string[];
  // What follows --for as a number, present only with the flag; the wiring refuses one that is not above 0.
  forMinutes?: number;
  json: boolean;
}

export function readFlags(args: readonly string[]): Flags {
  const forAt = args.indexOf("--for");
  return {
    loops: loopFlags(args),
    ...(forAt >= 0 && { forMinutes: Number(args[forAt + 1]) }),
    json: args.includes("--json"),
  };
}
