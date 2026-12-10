// Preloaded by `npm test` (--import). Drops toddler's own run lines so they don't
// bury real test output. Tests that replace console.log/error still see them.
// Set TODDLER_TEST_OUTPUT=1 to let everything through when debugging a failure.
const own = /^\[(issue #|quota\]|run\]|cleanup\]|login\])/;

if (!process.env.TODDLER_TEST_OUTPUT) {
  for (const method of ["log", "error", "warn"] as const) {
    const original = console[method];
    console[method] = (...args: unknown[]) => {
      if (typeof args[0] === "string" && own.test(args[0])) return;
      original.apply(console, args);
    };
  }
}
