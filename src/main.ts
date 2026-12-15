#!/usr/bin/env node
import { main } from "./cli/index.ts";

// This runner uses subscriptions exclusively; avoid accidental metered API use.
for (const key of ["OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY"])
  delete process.env[key];

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
