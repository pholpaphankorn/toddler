# Issue 188: terminal notification manual check

Not performed: this stage runs without an attached terminal or an interactive
desktop session. Terminal and iTerm window/tab selection and the macOS Automation
permission prompt still need to be checked on an interactive Mac.

On this stage's Mac, querying the frontmost application with System Events
failed with macOS error -10827. Creating a pseudoterminal also failed with
`OSError: [Errno 34] Result too large`. Neither application could be checked
interactively here.

Rechecked during review on 2026-12-15: `tty` returned `not a tty`, and asking
System Events for the frontmost application again failed with error -10827.
The four requested interactive checks (attention and run end in each of
Terminal and iTerm with another window or tab active) remain unobserved.

Rechecked during the subsequent implementation stage on 2026-12-15: `tty`
again returned `not a tty`, and System Events again failed with error -10827.
No interactive results can be observed from this session.

Rechecked again on 2026-12-15: `tty` returned `not a tty` and System Events
returned error -10827. The requested Terminal and iTerm checks remain unobserved.

Automated tests use a fake terminal device and `osascript` for both applications,
missing application, closed tab, and refused permission. They cannot establish
that the real applications accept the AppleScript or move the intended tab.

Review recheck on 2026-12-15: `tty` again returned `not a tty`, and the
System Events frontmost-application query failed with error -10827. The four
interactive bell-count and focus observations remain unavailable.
