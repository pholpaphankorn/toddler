// Owns the names of the loops a run can hold and which of them a run starts. Leaves what each loop does to the runner.
export const loopNames = [
  "implement-review",
  "testing",
  "security",
  "refactoring",
] as const;
export type LoopName = (typeof loopNames)[number];

const unknown = (name: string) =>
  new Error(`Unknown loop "${name}"; valid loops are ${loopNames.join(", ")}`);

// The loops to start: those named by --loop, else every loop the config enables. An unknown name is refused.
export function selectLoops(
  enabled: readonly string[],
  requested: readonly string[],
): LoopName[] {
  for (const name of [...enabled, ...requested])
    if (!(loopNames as readonly string[]).includes(name)) throw unknown(name);
  return [...new Set(requested.length ? requested : enabled)] as LoopName[];
}

// The loops a command line selects: the --loop flags in its arguments over those the config enables.
export function loopsFor(
  enabled: readonly string[],
  argv: readonly string[],
): LoopName[] {
  return selectLoops(enabled, loopFlags(argv));
}

// Every --loop <name> or --loop=<name> in the arguments.
export function loopFlags(argv: readonly string[]): string[] {
  const names: string[] = [];
  argv.forEach((arg, i) => {
    if (arg === "--loop") {
      const name = argv[i + 1];
      if (name === undefined || name.startsWith("--"))
        throw new Error(
          `--loop needs a name; valid loops are ${loopNames.join(", ")}`,
        );
      names.push(name);
    } else if (arg.startsWith("--loop=")) names.push(arg.slice(7));
  });
  return names;
}
