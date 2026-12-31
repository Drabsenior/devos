# ADR 0037: Tabs in the middle of the Mac's workspace

## Status
Proposed (2026-12-29).

## Context
Said by voice on 2026-12-29: "The build page I would like it to have like a small window on the midsection that can like a tabs so I can switch between and get inside them. Like we have some kind of on editors like cursor or visual studio code." Asked where, how and what, the answers were: the middle of the Mac's workspace; running builds get a tab by themselves; chats and sessions too. The workspace showed one thing at a time, and ADR 0028 (the same build, a window each) didn't cover switching inside the main window.

## Decision
1. **A row of tabs above the middle** of the workspace (`phone/lib/tabs.dart`), shown only when there is one. The first tab is the note box, also with a project picked (what you choose for the note then happens in that project; until 2026-12-31 it was a new chat there), and can't be closed.
2. **What gets a tab.** A build that is running or waiting for you gets one by itself, without taking you off what you're doing. Anything you open from a list (a chat, a finished build, a note, a session, an investigation) gets one too. From inside a tab, a build or conversation gets its own; a diff or a list opens above, with Back.
3. **Tabs stay until you close them** (×, middle click, ⌘W), also after the build ends. A running build you closed isn't reopened while it goes on. ⌃Tab and ⌃⇧Tab go round them. Each title starts with the same mark as its window's (● ✋ ✓ ■ ✕).
4. **Each tab is kept as you left it** (scroll, typed words, open diff), built when first looked at. A tab behind another has its animations paused, doesn't ask the Mac about a session, and doesn't count as on screen: its "needs you" popup still shows.
5. **The side panels, terminal and title follow the tab's project.** Opening a note from the Notes list leaves that list as it was.
6. **The whole tab is tinted with how it is doing** (asked 2026-12-31), in the colours the lists use: needs you (amber), running, finished (green), failed (red), and stopped in grey (amber in the lists, where the word is beside it). Finished, failed and stopped lose the tint once you've looked: the tab in front, with the workspace on screen and DevOS the app you're in. Queued and paused have none.

## Alternatives considered
- **macOS's own window tabs** ("Merge All Windows", ADR 0028): a whole window each, without the projects and side panels, and only the ones you opened by hand. Still there.
- **Only one page, switched by the lists on the sides:** what there was.
- **Split panes:** not asked for.

## Consequences
+ Running builds are one click apart, and the projects and panels stay.
− Tabs aren't remembered after quitting; running builds come back by themselves.
− Many builds at once make a long row, which scrolls.
− A recording left running in a tab keeps going behind the others until you stop it or close the tab.
