# Issue 188: terminal notification manual check

Not performed: on 2026-12-15 this stage had no attached terminal (`tty`
returned `not a tty`), and System Events could not identify the frontmost
application (error -10827). Handed to a person as issue 310 (`.sandcastle/specs/14-small-wins/issues/310-check-terminal-bell-by-hand-on-mac.md`, label `adult`). An interactive Mac session is needed to
check attention and run-end bell counts and window/tab selection in both
Terminal and iTerm, with another window or tab in front.

Automated tests use a fake terminal device and `osascript` for both applications,
missing application, closed tab, and refused permission. They cannot establish
that the real applications accept the AppleScript or move the intended tab.

## Review follow-ups

- Manual check: still not possible in this stage. There is no interactive Mac
  session, no attached terminal and no Automation permission. A person must run
  it: with another window/tab in front, run toddler in Terminal and in iTerm,
  then record the attention and run-end bell counts and which window/tab came
  forward.
- `src/landing.ts`: recheck returning on abort is kept on purpose. Without it, a
  shutdown during a poll would mark the job landed and fire a terminal
  notification mid-shutdown. The next run's recheck picks the job up. Covered by
  "recheck ignores a landed result after cancellation".
- `nohup` from an open terminal keeps the controlling terminal, so the bell
  rings. Only a run with no controlling terminal writes no bell and does not
  fail. The test is renamed to say so.
