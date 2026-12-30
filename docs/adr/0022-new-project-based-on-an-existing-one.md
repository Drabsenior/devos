# ADR 0022: Work of its own starts as a new project based on an existing one, and an unsure guess asks where

## Status
Accepted (2026-12-25)

## Context
"I want to create a small app for my agents" (a phone version of the agent portal, a web app) was filed under `taxi-pay-agent-portal` at confidence 0.5. Start then ran Claude Code in the portal's own folder, over the developer's uncommitted changes, without asking. The router only named a new project for work to start now, never for a plan; the reason it gave ("whether it is a new app … is unclear") led to no question; and a new project could not be told which existing one it takes after. ADR 0012 already said that DevOS always asks below 0.7.

## Decision
1. **The router also gives `new_name` and `based_on`**, separately from its decision: a name when the thought describes an app or codebase of its own, and the known project it takes after. DevOS drops a name that is already taken and a reference it has no code for.
2. **Start asks where when the guess is unsure**: confidence under 0.7, or a `new_name`. The choices are the new project, the guessed one, or any other. A sure guess still starts with one tap.
3. **A project based on another** is a new repository. Its build is told where the reference's code is, to read it first, and not to change it. Nothing is copied.
4. **Notes ask the same way**, once, as long as the project is DevOS's guess. In a note's conversation, Claude's `start_build` is refused until the developer has said where, and can create the project.

## Alternatives considered
- **Copy the reference's code into the new project**: wrong when the platform differs (a web app and a phone app), and it brings its history and secrets along.
- **Always ask**: one more tap for the many thoughts whose project is clear.

## Consequences
+ A new app can't start inside the project it resembles without the developer choosing that.
− About half of past suggestions were under 0.7, so Start will often ask.
− Queue on a thought card, and adding a note to the automatic runs list, still use the project shown.
? Revisit if: the question comes up often for projects that were guessed right (then ask the router for the project's own confidence).
