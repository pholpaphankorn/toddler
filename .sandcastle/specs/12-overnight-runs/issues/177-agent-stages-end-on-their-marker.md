---
title: Agent stages end on their own end marker
labels: []
blocked_by: [154]
parent: 12
status: closed
---
## Parent

[Overnight runs](../spec.md)

## What to build

An agent that has finished its work but whose process never exits no longer fails the stage. Issue 162's fourth review printed its complete `<sandcastle-review>` verdict, then stayed silent until sandcastle's 600 s idle timeout killed it, and the valid review was thrown away. It had started background sub-agents, and something kept the Claude process alive after its last message.

Toddler tells sandcastle each role's end marker as its completion signal. Today none is set, so sandcastle waits for its default marker, which our agents never print. For the reviewer the marker is the closing `</sandcastle-review>` tag. The implementer prompt gains one fixed last line that serves as its marker. Once the marker appears, sandcastle stops the agent after its usual 60 s and returns the output as a success. The stage then goes on as normal: commits are collected, the review is parsed. An agent that goes silent before its marker still fails on the 600 s idle timeout, which stays as it is.

## Acceptance criteria

- [ ] Runner scenario: a reviewer prints a complete verdict, then hangs; the stage ends without an idle timeout and the verdict is used
- [ ] Runner scenario: an implementer commits, prints its end line, then hangs; the stage ends without an idle timeout and its commits are kept
- [ ] Runner scenario: an agent that hangs before printing its marker still fails as an idle timeout
- [ ] The implementer prompt states the fixed end line
