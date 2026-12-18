// Preloaded by `npm test` (--import) before any test file. Drops the commit identity the shell may export, so a test repository's own git config names its commits and a test never depends on who runs it.
for (const name of [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
]) {
  delete process.env[name];
}
