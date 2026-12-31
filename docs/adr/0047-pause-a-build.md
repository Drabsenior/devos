# ADR 0047: A build can be paused, and goes on when tapped or when the session resets

## Status
Proposed (2026-12-31).

## Context
Asked by voice on 2026-12-31: "have an option to pause sessions … if I long press one of the sessions, it should bring some
kind of pause and stop … where it can continue later. usage for the moment". Asked what they meant: pause to save usage;
it starts again on a tap or when the usage resets; Claude stops after the current step; builds only.

## Decision
1. **Hold a build's row** (long press; right click on the Mac) in Sessions on Home or in All sessions: Pause or Stop, and
   Continue on a paused one.
2. **Pause stops after the current step**, using Claude Code's `PostToolBatch` hook with `continue: false`
   (`terminal_reason: "hook_stopped"`, tried with Claude Code 2.1.358). A later "continue" goes on in the same session
   without repeating done steps. Until the step is over the build says "Pausing after this step", and can be told to keep
   going.
3. **Waiting for a permission or an answer, it pauses at once:** no step is under way. The question is taken back.
4. **A status of its own, `paused`**, treated as unfinished work wherever `paused_offline` is. The work is committed on the
   build's branch; its copy and conversation stay.
5. **It goes on by itself at the session's next reset**, noted when it was paused (with no reading: 5 hours later, past any
   session). A week that is used up holds it until the week resets. This is not the "when the session resets" list of
   automatic runs: that one starts as soon as there is room, which would undo a pause made to save usage.
6. **One waiting for room on the Mac** keeps what it was about to do, and starts when continued.

## Alternatives considered
- **Interrupt at once:** asked, they chose after the current step.
- **Stop plus the automatic-runs list:** would restart right away while the session still has room.
- **Keep the Mac awake until the reset:** hours of staying awake for work that was set aside. It goes on when the Mac is
  next awake instead.

## Consequences
+ Usage is saved without losing anything.
− A long step (a test run) is finished first.
− A Mac asleep at the reset continues the build when it wakes.
