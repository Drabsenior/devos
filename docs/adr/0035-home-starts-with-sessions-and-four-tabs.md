# ADR 0035: Home starts with your sessions, and the phone has four tabs

## Status
Proposed (2026-12-29). Changes point 5 of ADR 0034 on the phone.

## Context
Asked on 2026-12-29: "up here just what I'm currently working, … current session I started, current session that ended"; the recent ones "are very far down, I think they are the most important"; "most of the time where I navigate to is the notes page, which is now way further"; "a separate page: what is already done, built, not merged … the phone feature but the phone doesn't reflect the new update"; "reminders, needs you, I don't know what that is"; an ended batch "doesn't serve any purpose showing up here"; and 24-hour times are hard to follow. The manager build had just made the app open on the manager (ADR 0034). Asked which comes first, the developer chose Home.

## Decision
1. **Four tabs on the phone:** Home, Notes, Waiting, Manager. The app opens on Home; Back on another tab goes there. "Now" is "All sessions", from Home's "See all" and the menu. On the Mac nothing moved except Notes, which is third in the side bar.
2. **Home is, from the top:** one slim row (Mac connected or not, session and week used); sessions going on, all of them, those that need you first; sessions that ended, newest first, whatever became of them; then what needs you, reminders, today. Every session says where it stands in one coloured word, and what it used.
3. **"Needs you" is only what can't go on without an answer,** and isn't shown when there's nothing. Notes and reminders that came back are under "Reminders", by name. A build that only waits to be merged is on Waiting and not repeated there.
4. **Waiting has two sides:** what isn't merged or isn't in the apps yet, and what is done (the last month).
5. **The manager writes first.** With each reminder about finished work (ADR 0029), the project's manager says in its chat which builds aren't merged and whether the apps are behind. The notification names the builds. No Claude call; while you haven't answered, that message is brought up to date, not repeated.
6. **An ended batch leaves Home;** its report stays under Batch run.
7. **Times are 12-hour everywhere** (`clock.dart`, and the companion's notifications). A note's time is on a line of its own above its title, under the day it was added. Notes on your Today or Next list stand out, and a flag on each row puts one there.
8. **A voice memo stays in sight outside the app** on Android: its notification has the time running, what it's for, and Stop (`MemoNotice.kt`). On Android 16 it asks for a place in the status bar.

## Alternatives considered
- **The manager as the first page:** asked for on 2026-12-28, but it hides what is running behind a question.
- **A floating button over other apps for the recorder:** closest to other assistants, but needs Android's "display over other apps" permission.
- **An "important" mark of its own for notes:** a second thing to keep up beside the Today and Next lists.

## Consequences
+ What you started or what just ended is the first thing on the screen, and Notes is one tap away.
− Home no longer has the big Mac and Tasks tiles; the details are behind the slim row.
− Closing the app by swiping it away still ends a memo; what was said until then is kept (ADR 0024).
