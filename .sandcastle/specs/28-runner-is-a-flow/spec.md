# The run loop is a flow

## Problem Statement

The class that runs toddler through a night reads as a flow: start up, get ready, start work, wait, repeat, stop. Earlier work moved its steps into files of their own, but all of the run's state stayed on the class. Every step can read and change every part of it, so a maintainer cannot tell what a step depends on without tracing it, and a missing connection goes unnoticed: the sweep once stopped being told that a finder was running, and nothing failed.

## Solution

The run loop is a short function that shows the flow. The run is built from parts. Each part keeps its state and wiring to itself, shows a small interface, and names the other parts it uses. Nothing an operator sees changes: the same work starts in the same order, and every failure ends the way it did.

## User Stories

1. As a maintainer, I want to read one pass of the loop in a few lines, so that I can see what a run does without reading its details.
2. As a maintainer, I want each part to declare which other parts it uses, so that I can change one without checking all the others.
3. As a maintainer, I want a missing connection to be a type error, so that it cannot go unnoticed.
4. As an operator, I want runs to behave as before, failures included, so that the change costs me nothing.

## Implementation Decisions

- The steps of the loop are functions. One function builds the parts of a run; another runs the loop. They are separate because a session sweeps, waits and can be stopped before the loop begins.
- One pass has four parts: get ready, start work, decide what comes next, and wait or stop.
- Deciding is kept apart from doing. The decision takes facts and returns one answer. The facts are taken in one step with no wait before the decision, so no work can end or fail unseen in between.
- Filling the slots is split into reading the queue, choosing and starting. Choosing reserves quota and never waits, and starting takes the reservations over at once, so none is left behind.
- Each part hides its state: the stop control and the record of what is going on, the forge's outages, the disk and cleanup, the agents, the backlog, and the issue loop. Landing, the finders and planning are parts too. Only the saved jobs are plain data.
- A part is handed other parts whole, and its own type names them. It is handed only parts built before it. Only the loop is handed all of them.
- Building a run takes a few named groups of options and returns the parts themselves, so a caller uses the part that owns what it needs. An input is optional only where its absence means something, such as a default.
- Failures are caught at the same three levels as before: a failed read, a full disk, and anything else.
- This replaces the part of spec 15 that kept the Runner as one class. Its rule that no helper receives the whole class stands.
- The change lands in three commits: the new shape behind the old class, then callers and tests moved to it, then the class removed and the run split into parts.

## Testing Decisions

- While the old class still stands in front, no existing test is edited: they are the independent check that behaviour is the same.
- Failure behaviour that had no test is pinned against the old code first.
- When tests move, their assertions stay. A test that checks a field that disappears checks what the field caused instead.
- The outage handling, the stop control, the decision, choosing, starting work and the order of a pass get direct tests.

## Out of Scope

- Any change in behaviour, harsh failure handling included.
- How many projects or repositories one run covers.

## Further Notes

Built as three commits, with no issues. The decision record holds the diagrams, the failure table and which parts each part uses.
