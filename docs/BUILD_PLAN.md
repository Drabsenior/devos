# DevOS build plan (v1)

Decisions come from the spike phase: `docs/adr/` (all 13 accepted 2026-12-13) and `docs/SPIKES_SUMMARY.md`. Raw findings stay in `~/Code/devos-spikes`.

**Stack:** companion in TypeScript/Node (`companion/`), phone app in Flutter (`phone/`, Android first, iPhone too). During development, agents only work in `~/devos-spike-sandbox/`.

## Milestone 1: the first slice, end to end
> From the phone: start a task in a sandbox project → watch its output live → approve one permission request → see it finish.

**Companion**
- Runs one agent through the Agent SDK, driving the installed `claude` (ADR 0001), as one streaming session with our own session record (ADR 0003), in its own git worktree and branch (ADR 0005).
- Permission requests go into a durable approval queue and wait for an answer from the phone (ADR 0002).
- HTTP + WebSocket server bound only to the Mac's Tailscale address (retry until the interface has it), with a random token on every request (ADR 0010).
- Every event has an id and is kept, so the phone can catch up from its last id; heartbeat every 5 s; dead clients dropped.
- Storage for the queue, session records and events: to decide at the start (SQLite is the likely choice).

**Phone (Flutter)**
- Pairing: enter or scan the Mac's address and token once.
- Screens: task list, "new task" (project + prompt), live output, approval card (allow / deny, with the reason).
- Reconnects by itself on app foreground and when heartbeats stop; shows "Mac not responding since HH:MM" instead of a stale "live".

**Done when:** on the Android phone over mobile data, a task in `~/devos-spike-sandbox/project-a` starts, its output streams live, one permission request is approved from the phone, and the task finishes; locking the phone mid-task and coming back loses no events.

**Status: done 2026-12-13** on a Galaxy A16 (Android 16) over Tailscale, with both devices on the same phone hotspot (reach over the internet was shown in spike 08). Two tasks from the phone: one approved write (`HELLO.md` in its own worktree, main checkout untouched); one 20 s command with the app closed meanwhile, fully caught up on reopening. Claude Code ran `sleep 20 && echo finished` without asking: read-only commands never reach the approval queue.
**Review and merge (done 2026-12-13):** a finished task's leftover changes are committed to its branch; the phone shows the diff and whether it merges cleanly; Merge builds the merge commit with `merge-tree` + `commit-tree` (no checkout touched) and moves the base branch only by fast-forward, which git refuses over uncommitted user changes; Merge and Discard remove the task's worktree and branch. Checked by `companion/scripts/review-test.ts` (15/15) and on the phone. Clean merges don't need ADR 0005's merge worktree; it stays for the conflict case.
**Not built yet:** resolving conflicts (ADR 0005's merge agent), dependency install in new worktrees, and the overlap warning before parallel tasks.

## Milestone 2: working while you're away
**Progress 2026-12-13:**
- Done: keep-awake while tasks work or are paused (`caffeinate -s -i -w`, ADR 0007's fallback); away mode from the phone (AC only; ends when unplugged or at the first unlock after a lock, the latter untested); sleep noticed from gaps in a 5 s tick; offline pause and automatic resume, retries shown as status (ADR 0009); "may be stuck" after 5 min without events, with Stop / Keep waiting (not yet seen for real); Stop, Resume and follow-ups from the phone.
- Checked by `scripts/outage-test.ts` (5/5, outage simulated with a local proxy) and `scripts/phone-test.ts` on the Galaxy A16 (12/12). The phone test found the New task sheet's Start button half under Android's navigation bar (fixed).
- LaunchAgent (2026-12-13): `companion/scripts/install-launchagent.sh` resolves node/claude/git from the login shell into the plist's PATH, refuses protected folders, logs to `~/Library/Logs/DevOS/`, keeps the token out of the log, and checks tools at each start (missing ones shown on the phone). Restarted by launchd ~10 s after a kill; the phone test passed 12/12 against it. Not yet seen: start at login after a restart.
- "Before you leave" (2026-12-13): tasks can be queued; the check shows the Mac's state (power, tools, internet, Docker when a project needs it, automatic macOS updates, what only works at the Mac) and, per task, the rules the permission memory proposes (latest answer wins, any project, edits re-scoped to the task's own copy, reads of other projects and risky rules never proposed, "you said no before" listed). One tap starts them with those rules as `allowedTools`, optionally with Away mode. Every phone answer is remembered (`permission_memory`).
- Guard (ADR 0008): a `PreToolUse` hook makes risky commands ask with a reason shown on the card, whatever the rules say; it matches git's real subcommand (`git commit -m "push it"` is fine, `git -C x push` is not).
- Checked by `scripts/memory-test.ts` (9/9, no Claude calls), `scripts/leave-test.ts` (6/6: a familiar task ran with zero approvals; `--amend` still asked under a pre-approved `git commit *`) and the phone test's leave part (5/5, zero approvals). An edit rule for the task's copy also covers shell redirects into it (`printf … > NOTE.md`).
- Push notifications (2026-12-13): Firebase project `devos-*****`; the companion sends through FCM HTTP v1 with a service-account JWT (no SDK), only "<project>: a task is waiting for your approval / finished / failed / couldn't resume / may be stuck", never commands or code; one notification per task (tag), replaced as it moves on. Verified on the locked Galaxy A16 (read back with `adb shell dumpsys notification`): a test push, then a real task's approval notice replaced by "finished".
- Tapping a notification opens its task, both with the app in the background and after Android killed it (`scripts/push-tap-test.ts`, no Claude calls).
- Milestone 2 is done except: notifications use Android's default channel (no heads-up pop-up; a DevOS channel needs a local-notifications plugin), approving straight from the notification, firebase_messaging 17's new FID `register()` API (we use the deprecated token API, which works), and the optional planning pass (ADR 0008 decision 5).

- Companion as a LaunchAgent at login, with a full PATH and no projects in protected folders (ADR 0006).
- "Before you leave" check: today's queued tasks, what each needs, pre-approval from the user-wide permission memory behind the guard hook (ADR 0008), at-the-Mac warnings (restart password, Docker, updates).
- Keep-awake while agents run, and away mode on power (ADR 0007).
- Network drops: "paused, offline" and automatic resume (ADR 0009).
- Push notifications for approvals when the phone is locked (Firebase Cloud Messaging; to design).

## Milestone 3: inbox, router and voice
- Thought inbox on the phone (typed and voice).
- Haiku router suggests where placeless prompts go; handoff summaries for finished tasks (ADR 0012).
- Voice memos transcribed with the Gemini API, key in the macOS Keychain (ADR 0013).

Progress:
- Typed inbox and router (2026-12-13): thoughts jotted on the phone are sorted by one Haiku call (structured output, no tools) into new task in a project / follow-up to a recent task / new project / note, with confidence and a reason; the phone shows the suggestion and nothing starts until you pick (Start, Queue, Send as follow-up, Create and start, Keep as note, Dismiss, or "Something else…"). The router reads one-line project descriptions, editable on the phone (Projects screen); without one it falls back to the README, package.json, then tracked file names. Projects or tasks the router names are checked to exist. "New project" makes a git repo in the projects folder. Every suggestion and choice is stored (`inbox.agreed`) for ADR 0012's shadow-mode accuracy.
- Checked by `scripts/inbox-test.ts` (8/8; the router got 6/6 test thoughts right, about $0.004) and the phone test's inbox part (`ONLY=inbox`, 6/6).
- Voice memos (2026-12-13): the phone records 16 kHz mono WAV (mic button in the Inbox, up to 5 minutes) and uploads it; the Mac keeps the audio 30 days (`companion/data/audio/`, then deleted), transcribes it with Gemini `generateContent` (`gemini-3.5-flash-lite`, stable; `DEVOS_GEMINI_MODEL` to change; project names sent as a vocabulary hint) and the exact transcript becomes the thought, sorted by the same router. The key is read from the Keychain (`security … -s dev.devos.gemini -a devos`) on each use, never stored or logged. Checked with a memo spoken by macOS `say`: transcribed word for word, routed to project-a. Gemini's docs (Dec 2026) recommend the newer Interactions API for new projects; generateContent is still documented.
- Recording on the phone works (`ONLY=voice`, 4/4). Finding: 11 s of room silence (peak -59 dBFS) came back from Gemini as "ctx11", a project name from the vocabulary hint. Now the Mac measures speech in WAV memos first (time above -45 dBFS; speech is around -27) and skips Gemini under 0.3 s, Gemini is told to answer NO_SPEECH when no words are spoken, and "Try again" sends a memo anyway.
- First real memo (2026-12-13): "In the math utils, add a function…" came back from gemini-3.5-flash-lite as "The math utils are function…": the first words were quiet (-40 to -48 dBFS, after the tap's click), the verb was lost, and the router filed it as a note. On that file, gemini-3.5-flash-lite and gemini-transcribe-1 lost "add"; gemini-4-hydrogen kept it 3/3 (6-11 s); gemini-3.5-flash was right but took 80-140 s even with thinking off. Default is now gemini-4-hydrogen (paid list price $1.50/$7.50 per M tokens, about $0.003 for a 1-minute memo, an estimate). The recorder now uses Android's auto gain and noise suppression, and any thought's text can be edited on the phone ("Edit text", then it's sorted again; Gemini's transcript is kept).
- Clean-up of spoken memos (2026-12-13, the developer's request: memos are thinking out loud, mumbled and repeated): the router call also returns `clean_text` for a memo, which drops filler, repeats and false starts, fixes clearly misheard words using project names and recent tasks, keeps every requirement, adds nothing, lists several points as lines, and marks unclear parts "(?)". It becomes the thought's text (card label "cleaned up"); Gemini's exact transcript stays in `transcript` ("What you said" on the card) and is appended to the agent's prompt. The developer's own edits are never rewritten. Checked on two rambling `say` memos and a real 75-s memo with two fixes: both split into lines, and a likely misspeak ("less than a minute old") was flagged rather than silently changed.
- Left: one memo is one thought (ADR 0013 decision 2 wants a memo split into several items), handoff summaries when a follow-up continues finished work (ADR 0012 decision 5).

## Milestone 4: usage view
- 5-hour and weekly % from the freshest source, with its age; per-task tokens from `modelUsage`; every projection labelled as an estimate (ADR 0004).

Progress (2026-12-13):
- Sources checked again on Claude Code 2.1.346 / SDK 0.3.337: every task run gets a `rate_limit_event` whose (untyped) `unifiedWindows` gives the 5-hour and weekly use as 0-1 with reset times; the experimental usage call in a session with no turn takes about 0.6 s, no model call, one decimal, 8 windows; the same call fails once a one-shot query has finished (no "after the task" reading); a resumed run's `modelUsage` covers only that run, so summing per task is right.
- `companion/src/usage.ts`: readings stored with source and time; polled every 10 minutes and on "Check now"; the newest reading wins, except that a poll can't lower a task reading in the same window (spike 03's lag); a window past its reset shows no value; push warnings at 70% and 90% of the 5-hour and weekly windows, once each (`DEVOS_USAGE_WARN`); per-task tokens summed per model; DevOS's own spend today and over 7 days (tasks, and the router; Gemini kept apart), labelled as estimates at API prices.
- Phone: a "Claude plan · 5 h 57% · week 52%" line under the Mac line, and a Usage screen (bars, reset times, "as of" and source, old readings greyed, costliest tasks).
- Checked by `scripts/usage-test.ts` (9/9, no Claude calls). Phone test `ONLY=usage` written, not yet run (phone off wireless debugging).
- Not done: "tokens per 1%" calibration (ADR 0004 decision 6), the optional statusline source.

## Milestone 5: terminal fallback
- Phone terminal with a server-side screen model, one viewer owning the size, and a labelled key bar with Ctrl (ADR 0011).

**Status: done 2026-12-13.**
- `companion/src/terminal.ts`: a PTY (node-pty) plus a headless xterm per session. A viewer slightly behind gets the output it missed; a new or far-behind one gets the serialized screen, then the stream. The newest or typing viewer owns the size; others follow at it ("Use my screen size" takes over); terminal-query answers from a follower are dropped. The shell starts when the first viewer connects, at its size (starting at 80x24 and resizing made zsh print the prompt twice). Shells start in a sandbox project, a task's worktree or the sandbox folder, without CLAUDE* variables; they end when the companion restarts, and after a day unused.
- The page (`companion/src/term-page.html`, xterm.js) is served by the companion with the token on the page, its files and its WebSocket. The phone opens it in url_launcher's in-app web view, so the token stays out of Chrome's history.
- Found on the phone: Android 16 draws apps under the navigation bar and the keyboard. The key bar's second row was hidden under the navigation bar (the app now passes the bar's height, `?pb=`), and the keyboard covered the whole key bar (the page now sizes itself to `visualViewport`: 42 rows without the keyboard, 23 with it, key bar just above it).
- Also found: closing a terminal crashed the companion (a viewer's close tried to resize the ended shell). Fixed and covered by the test.
- Phone: menu → Terminals (start in a project or the sandbox folder, list, reopen, close) and a terminal button on each task.
- Checked by `scripts/term-test.ts` (21/21, no Claude calls) and `scripts/phone-test.ts` `ONLY=terminal` on the phone (7/7).
- Not done: a read-only "watch" mode, and the Mac browser as a second viewer was only tested by script.

## Milestone 6: notes (the developer's priority, 2026-12-13)
The developer works on many projects at once and mostly jots down ideas, not work to start now. First version asked "How urgent?" after each one; the developer didn't want to pick anything while talking, and found "ideas" an odd name. So:

**Status: done 2026-12-14.**
- One **Notes** screen (the task list's notes button; badge = notes due + ones waiting for a tap). Type or tap the microphone at the bottom and keep going: nothing to pick. A memo is transcribed and cleaned up (milestone 3).
- DevOS files every note itself: the project (a known one, a new notes-only one, or "general" for notes about no project) and the urgency (today / this week / this month / someday), both shown as "(guessed)" until the developer changes them. Checked: "project-b: the greeting should say good morning before noon, kind of urgent this week" → project-b, This week, both guessed.
- Only a clear request for work now ("start now: …") waits for a tap (Start / Queue / follow-up / new project), with "Just keep it as a note".
- A note that repeats an open one is filed on its own and linked: "Looks like your note …" with Merge into it / Keep both.
- Notes grouped by project with counts; states not built / building / built, not deployed / deployed / dropped ("general" notes: open / done / dropped). Reminders by urgency (first after 2 h / 1 d / 4 d / 14 d, then every 1 / 2 / 7 / 30 days, never 22:00-08:00), one grouped push; a tap opens Notes. "Remind me tomorrow" snoozes. A note in a project with code can be built now, queued, or put in the automatic-run list (milestone 7); when its task is merged it becomes "built, not deployed".
- Notes-only projects: a name and a line, no folder; DevOS never touches their code.
- Code: `companion/src/ideas.ts` (notes are "ideas" in code and API), router changes in `inbox.ts`, `phone/lib/ideas_screen.dart` (Notes), `inbox_screen.dart` (capture bar and note cards).
- Checked by `scripts/ideas-test.ts` (28/28: 20 rules plus 8 notes through the sorter, about $0.007) and `phone-test.ts` `ONLY=notes` on the phone (6/6: typed note filed with guesses, changed, reminder push opens Notes with it under "Due now", which is now at the top).

## Milestone 7: automatic runs before usage resets (asked 2026-12-13)
**Status: done 2026-12-14.**
- Only tasks the developer puts in the "run before usage resets" list run by themselves: a queued task's switch, a note's "Run before usage resets", or Automatic runs → Add. Notes never run by themselves.
- When: by default in the last 24 h before the weekly window resets, if the week is under 90% used and the 5-hour window under 85%; optionally (off by default) in the last hour of each 5-hour window, if under 80%. Needs a fresh usage reading, the Mac online, and no other automatic run going: one at a time, oldest first. Checked every 5 minutes and when usage or a run changes. A push says what started.
- Safety: an automatic run is told it is unattended (finish properly with tests, or say plainly what is not done). The guard refuses pushing, deploying, releasing, publishing and running on other machines (`git push`, `vercel`, `firebase deploy`, `npm publish`, `docker push`, `gh pr create`, `ssh`, `rsync` to a host, …) instead of asking; other risky commands still ask the phone. A follow-up from the developer is attended again. The work is never merged automatically; tasks show "ran automatically".
- Pre-approved permissions come from the permission memory, as in "before you leave" (ADR 0008).
- Phone: menu → Automatic runs (switches, next chance, the list, other queued tasks to add, the rules).
- Code: `companion/src/autorun.ts`, guard in `memory.ts`, unattended system prompt in `agent.ts`, `phone/lib/autorun_screen.dart`. Checked by `scripts/autorun-test.ts` (36/36, no model calls: the agent is `/usr/bin/false`) and `phone-test.ts` `ONLY=autorun` (3/3).

## Rules that carry over from the spikes
- Network servers bind to the Tailscale address (or 127.0.0.1), never `0.0.0.0`; anything that can run commands needs a token.
- Shells and agents started by the companion get no `CLAUDE*` variables from its own environment.
- After `npm install`, node-pty's `spawn-helper` needs `chmod +x` (milestone 5).
- Usage and cost figures are estimates and are labelled as such.
