# ADR 0024: A model and effort for one chat or build, and Auto's choice on its button

Date: 2026-12-26. Status: accepted.

## Context
The developer likes Auto, and asked for two things beside it: "a manual override of model and effort", and "even in auto mode, I want to see which model and effort combination you selected". The button beside the message box could already change both, but for every build or chat from then on. Asked beforehand, they chose: a pick lasts for "this chat or build", and Auto's choice shows "on the button too".

## Decision
1. **A pick on the button is for that chat or build only,** from its next message until changed. It is kept on the Mac in `claude_picks` by scope: `build:<task>`, `chat:note:<id>`, `chat:activity:<id>` or `chat:<chat>`. The order is this one's pick, then the default for chats or builds, then the Mac's settings.
2. **The default for everything stays** under "Claude for builds", which the button's menu opens with "Change the default for all…".
3. **Chat and build stay apart** (asked 2026-12-23), so a note's or activity's page has a button for each. A build that doesn't exist yet can be picked for: the pick waits on the note (`build:note:<id>`) and moves to the build when it starts. A new task or chat sends its pick along.
4. **Model and effort can be picked separately.** A model alone gets its effort from the Mac's settings. An effort alone keeps the default model; with Auto, Auto then picks only the model.
5. **Auto's choice is on the button** ("Build · Auto: Opus 5.6 · high"), with its reason in the menu. A build keeps it in `run_why`, set before Claude starts; a chat reply says it while it is being written. A pin on the button means the developer picked.
6. **Picking a model for a new chat means Claude answers it,** also when Gemini is the default for new chats.

## Consequences
- A running build keeps what it started with: a pick counts from its next message.
- Open apps hear of a change through a `claude` event that isn't stored; they load the picks when they connect.
- An older Mac companion doesn't send `picks`, and the app then offers only the default.
- Test: `companion/scripts/pick-test.ts` (no Claude calls) and `phone/test/claude_chip_test.dart`.
