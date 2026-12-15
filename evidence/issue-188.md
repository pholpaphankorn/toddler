# Issue 188: terminal notification manual check

Not performed: on 2026-12-15 this stage had no attached terminal (`tty`
returned `not a tty`), and System Events could not identify the frontmost
application (error -10827). An interactive Mac session is still needed to
check attention and run-end bell counts and window/tab selection in both
Terminal and iTerm, with another window or tab in front.

Automated tests use a fake terminal device and `osascript` for both applications,
missing application, closed tab, and refused permission. They cannot establish
that the real applications accept the AppleScript or move the intended tab.
