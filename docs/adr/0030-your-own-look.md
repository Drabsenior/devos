# ADR 0030: You set how DevOS looks, on the app itself, and keep the looks you like

## Status
Proposed (2026-12-29).

## Context
Said by voice: "Some kind of design choices. Let's say border roundness. Let's say I want to move certain things up and down … by moving some kind of cursor and seeing what I like … and pick it." Asked beforehand, the answers were: DevOS first, other projects later; besides corners also text size, colors and theme, spacing, button and card style; Home's sections can be moved and hidden; a panel over the app; saved looks to compare.

## Decision
1. **A look** (`Look` in `phone/lib/look.dart`) is one small set of values: corners, text size, spacing, color, strength, light or dark, button and card style, and Home's sections in order with the hidden ones. `lookTheme` turns it into the app's theme. With nothing changed it is exactly the look DevOS had (a test compares them).
2. **A panel over the app** (`design_panel.dart`), above every page, not a settings page with a sample: each slider moves the real pages. It can be dragged out of the way and folded, and the app under it works. The panel's own corners, spacing and text stay as they come, so a slider never moves away under the finger. Undo takes back a whole drag.
3. **Saved looks:** a small picture of each; a tap puts the whole app in it. Changes not saved yet are one more of them, and stay while you look at another.
4. **"Needs you", when hidden, still shows while Claude waits for your answer**: hiding it must not leave a build waiting unseen. A new DevOS waiting to be installed likewise stays at the top until you say later.
   The sections are those of Home as ADR 0035 arranged it. On the phone the panel rests above the tabs.
   **The Mac's Overview has its own sections** (asked 2026-12-31, by voice; `overview.dart`): two sides that scroll on their own, your open notes and what isn't merged on the left; projects (last worked on first), what needs you, ongoing tasks, built and not checked, and recently done on the right. Threads, the brief, reminders, ended sessions and "Ready to start" are left out. A section moves up and down its side, or is hidden.
5. **Kept on each device** (shared preferences): the phone and the Mac have different sections and screens.

For new screens: `rounded(context, 14)` instead of `BorderRadius.circular(14)`, and `spaced(context, …)` for gaps between cards; the number is the one in DevOS's own look.

## Alternatives considered
- **Looks kept by the companion, shared by phone and Mac:** more to build, and one size rarely suits both. A look is plain JSON, so it can be added.
- **Changing the text theme for text size:** misses text with a size of its own. The text scaler reaches everything, and multiplies the device's own setting.
- **Any project's design from the start:** needs its app running and a way to write the choice into its code. Later, as answered.

## Consequences
+ Trying a look costs nothing and is undone in one tap.
− Padding inside most cards and pages is still fixed; spacing reaches lists, buttons, fields, the gaps between cards, and Home.
− Colors with a meaning of their own (red for late, green for done, the diff) don't follow the look.
