# ADR 0028: Tasks open in Mac windows of their own, all drawn by one running app

## Status
Proposed (2026-12-28).

## Context
Said by voice on 2026-12-28, about the desktop app: "I wanted to have multiple windows opened so I can navigate between each task that's running." The desktop app had one window, showing one task at a time.

## Decision
1. **Real macOS windows**, one per task, opened only when you ask: the button on a task's page and on each running row, or "Open each in its own window" for everything running (builds, investigations, Claude Code sessions). ⌘`, the Window menu, Mission Control and "Merge All Windows" (tabs) come with macOS. A title starts with how the task is doing: ● working, ✋ waiting for you, ✓ finished, ■ stopped, ✕ failed.
2. **One engine, one Store.** Every window is a view of the same running app (`ViewCollection` in `phone/lib/windows.dart`; the windows are made in `MainFlutterWindow.swift`).
3. **Notifications pop up in the window you're in**, and lead to the task's own window if it has one, else to the main window.
4. **Closing the main window** while others are open hides it; ⌘0 or the Dock icon brings it back. Closing the last window quits.

## Alternatives considered
- **An engine per window** (what the multi-window plugins do; only public Flutter API): each would have its own Store. Starting one takes a recording in progress elsewhere for one that was cut off, and sends what another is already sending (`kept.dart`, ADR 0024). It also means a connection and a full copy of the state per window.
- **Tabs or split panes inside the main window:** not windows; can't go on a second screen.
- **Flutter's own windowing API:** experimental, off on the stable channel, and it makes the main window too.

## Consequences
+ A window costs little and is never out of step with the others.
− Several views on one engine needs `enableMultiView`, which is in the macOS engine but not in its public headers (checked with Flutter 3.41.9). Without it the app starts with one window as before and the buttons don't show. After a Flutter upgrade, check that they still do.
− The same task can be open in the main window and in its own: words typed in one box don't appear in the other until it's opened again.
− Which windows were open isn't remembered after quitting.
