# Issue 188: terminal notification manual check

Not performed: this stage runs without an attached terminal or an interactive
desktop session. Terminal and iTerm window/tab selection and the macOS Automation
permission prompt still need to be checked on an interactive Mac.

Automated tests use a fake terminal device and `osascript` for both applications,
missing application, closed tab, and refused permission. They cannot establish
that the real applications accept the AppleScript or move the intended tab.
