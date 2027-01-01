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

## Milestone 8: home page, quick chat, prompts, usage notifications (asked 2026-12-14)
**Status: done 2026-12-14.**
- **Home is a dashboard**: six rounded status tiles (Connection, Mac, Session, Week, Tasks, Automatic runs), each opening its details, then only what's **Due**: approvals waiting, tasks that couldn't resume, notes waiting for a decision, and notes due. Everything else is in the side menu (☰). No bottom bar and no lists on Home: the developer found both crowded.
- **One "+" button** (Home): tapped, it shows **Note** and **Task** beside it; each opens a rounded field ("Note" / "Task") with a voice button: one tap starts recording, another stops. A spoken note is sent as it is; a spoken task fills the field to check first (`POST /api/transcribe`). A task goes to the project picked in the chips (the last one used by default). Notes has its own "+" for a note.
- **Rounded corners everywhere** (`roundedTheme` in `main.dart`): cards, fields, buttons, sheets, dialogs, menus, chips, snack bars.
- **Connection status is one word** (live / offline / connecting); tapping it explains since when and what to check, with Try again. The Mac line keeps its place while reconnecting, so nothing below jumps.
- **Tasks by project**: one row per project with counts ("1 active · 2 to review"); a project's page shows what's open, finished ones folded.
- **Notes reorganized**: on their way, needs a decision (long ones shortened to 3 lines), due now, added today, then one row per project; a project's page has the state filters. Notes about no project read "Unclassified".
- **Quick chat** (`companion/src/chat.ts`): Claude with nothing loaded (no tools, no code, no project files), streamed to the phone. Measured 1.2–2.3 s to the first words, about 3 s in all (Sonnet; `DEVOS_CHAT_MODEL`). It knows the projects' descriptions and, in a project's chat, that project's open notes; it can't see code or run anything. Voice works (Gemini transcribes, the words are sent). A reply, or a Haiku summary of the chat, can be kept as a note. Partial replies are sent to phones without being stored (`flash`); the finished message is stored. Uses the subscription.
- **Claude prompts** (`companion/src/prompts.ts`): what was typed into Claude Code on the Mac (`~/.claude/history.jsonl`), by project folder, newest first, live; the home folder is "Unclassified". Typed text only (never pasted content), folder names only (never paths). Read-only: copy, or keep as a note.
- **Usage notifications** with a switch each: 30 min before the 5-hour session resets, a day before the week resets, when a limit is hit (with the reset time), when it resets (the week always; a session only if it was at least half used), and at 70%/90%. Once per window; tapping opens Usage.
- Fixed: a phone replaying old events could bring back notes deleted since (it now asks for the current state when the replay ends); a new phone gets the latest 2000 events, not the oldest.
- Tests: `scripts/chat-test.ts` (6/6), `scripts/prompts-test.ts` (7/7), `scripts/usage-test.ts` (19/19); phone `ONLY=layout` (7/7), `ONLY=chat` (4/4), `ONLY=usage` (6/6), `ONLY=notes` (5/6: the reminder push arrives and its tap opened Notes in one run, but the test can't always find it in Android's notification list).

## Milestone 9: notes and conversations as one, exact reminders, run when the session resets (asked 2026-12-14)
**Status: done 2026-12-14.**
- **No separate chat: every conversation lives in a note.** A note that asks something ("should I…?", "what's the best way to…") is answered by itself (the sorter's `answer_now`); a plain idea isn't. **+ → Note** has an **Ask Claude** button (also while recording): the note opens at once and the answer streams in while the note is filed. A note's page shows the note, its reminder, where it stands, then the conversation; type or talk at the bottom to go on. Each reply has **Add to note**; the ⋮ menu has **Add a summary to the note**. The note list shows a reply count. The Chat screen is gone.
- **Exact reminders:** next to the urgencies, **📅 Pick a date** opens a calendar, then a clock ("Reminds you Tue 16 Dec, 09:15"; `remind_by = 'you'`). Picking an urgency again goes back to the usual reminders.
- **Automatic runs has two lists, both filled only by the developer:**
  - **When the session resets:** starts as soon as the session has room, or at its reset. **A task cut off by the session limit joins it by itself** (`limit_hit`; switch on by default) and continues its own session from where it stopped.
  - **Before usage resets:** the earlier behaviour (milestone 7).
  - **Add** lists every task not done (queued, stopped, failed, needs you; the last three continue their session) and every open note in a project with code (it becomes a task). A task's page has Run / Continue automatically.
- Tests: `scripts/autorun-test.ts` (49/49), `scripts/chat-test.ts` (14/14, notes conversation); phone `ONLY=chat` (5/5, first answer on screen in 9.6 s), `ONLY=notes` (7/7 with the calendar and clock, and the reminder push this time), `ONLY=autorun` (4/4), `ONLY=layout` (7/7). The phone is held in portrait during tests (its rotation setting is put back after).

## Milestone 10: quieter fields, folded note details, chat that can look in the code (asked 2026-12-14)
- **Fields have one button beside them: voice.** Enter on the keyboard sends (a note) or starts (a task); there is no send or Ask button taking width. A focused field has a rounded outline; the + field floats as a rounded card above the keyboard.
- **Chat comes after a note is sent:** the "Noted" bar has **Chat**, which opens the note and has Claude answer it once it's filed. On a note's page, **Chat about this** does the same.
- **A note's page is the note and the conversation.** Reminder and where it stands are one line ("This month (guessed) · reminds in 3 d · Not built") that opens for the controls; long notes show 5 lines with Show all; Build / Queue / Run automatically are also in ⋮.
- **The app is portrait only**, whatever the phone's rotation.
- **"Look in the code"** (on by default for notes in a project with code): Claude may read that project to answer ("is the driver fee switch built? deployed?"): Read, Grep, Glob inside the folder and git's read commands (chained reads like `git status; git log` allowed), never `.env` or key files, nothing written or run. While it looks the reply shows "Reading src/fees.js…"; the answer ends with what it looked at.
  - **Finding:** Claude Code lets reads inside the folder and read-only commands through without asking, so `canUseTool` never sees them. The fence therefore runs as a PreToolUse hook on every tool call.
  - Measured: 7.7–10.2 s and about $0.03–0.05 (Sonnet, API prices, estimate) for "is it built and deployed?" on a small repo, against about 3 s without code.
  - **Replaced by "Full access" on 2026-12-23 (ADR 0018):** the chat is Claude Code as at the Mac: every project, `.env` included, and it changes and runs things when asked. A push or deploy waits for a tap on its card (ADR 0019). The switch is on every note; on by default where the project has code. The read-only fence is now only for activity assessments.
- Tests: `scripts/code-chat-test.ts` (25/25: 18 fence cases; the right answer about a switch that's committed but not pushed; asked to quote `.env`, it couldn't), `scripts/chat-test.ts` (14/14). Full access: `scripts/access-test.ts` (21/21) and, on the phone, `scripts/access-phone-test.ts` (11/11, 2026-12-23).

## Built-in Tailscale (asked 2026-12-14, ADR 0014)
The Mac no longer needs the Tailscale app: the companion runs `bin/devos-tailnet` (Go, Tailscale's tsnet), which joins the tailnet as the machine `devos` and forwards port 8790 to the companion on `127.0.0.1`.
- **Done when:** the phone reaches the companion through `devos` with the Mac's Tailscale app quit, and a phone paired to the old address moves by itself.
- **Mac checks (2026-12-14):** signed in once through the page the companion opened; API through `devos` 200 with the token, 403 without; WebSocket live; helper killed on purpose → back in 5 s with no new sign-in; companion restart → one helper, no leftover.
- **Phone (2026-12-14):** after installing the new app it moved to `devos` by itself: its connection details read "Mac: devos…", and the only live connection came through the helper. All phone tests then ran through `devos`.
- **Not yet checked:** the phone with the Mac's Tailscale app quit.
- **Build:** `npm run build:tailnet` (needs Go; `agent:install` builds it if missing). Without the helper, the companion uses the Tailscale app as before.
- **Later:** Tailscale inside the phone app (needs its own spike: no Android binding in `libtailscale`).

## Milestone 11: feedback from a day away (asked 2026-12-14)

The developer used DevOS outside for a morning and listed what got in the way.

- **Voice notes are never lost.** The phone records AAC (about 7x smaller than WAV) into an outbox and keeps each
  recording until the Mac confirms it; it retries on connect and every 30 s, and Home shows "N voice notes not sent
  yet". The Mac ignores a recording it already has (the phone's recording id). Before: a 90 s upload timeout deleted
  the recording. Gemini "503 high demand" is retried (2 s, 8 s, 20 s), and failed memos are retried every 5 min.
  Since 2026-12-27 this holds for everything you type too, and the outbox is "Notes on this phone" (ADR 0024).
- **Context-aware words.** Transcription is told it's a developer ("feature" not "future"); typed notes get typo
  fixes only (wording kept, the original kept as "What you said").
- **Chat:** Markdown answers that start with the answer, in the app's colours; no talk about itself; knows the last
  week's notes and tasks; Claude searches the web for recent facts; an answer style everywhere plus per project,
  shown as one compact line; Claude or Gemini (Gemini 3.5 Flash; Google Search on Gemini was refused with "quota
  exceeded" on the developer's key, so Gemini answers without the web then, and Claude answers when Gemini is busy).
- **One + and one box.** Type or talk, then the note opens: add more, **Chat**, or **Start as task**. DevOS labels
  each note brainstorm / idea / task / fix / question; tasks and fixes wait under "Ready to start" on Home.
- **Project page:** tasks by what they need, notes by where they stand. **Home:** Active (running tasks, recent
  conversations, recent Claude Code use on the Mac). **Prompts:** recent first, then by project.
- **Reminders pop up with a sound** ("Reminders and approvals" channel); other updates are quieter.
- **Real project folders, read-only:** a project can be linked to a git repository in the home folder; "Look in the
  code" may then read it. Never .env/key files (now also `*.env`, like `local.env`), searches show lines only from
  code files, and git's diffs leave secret files out. Tasks and agents still never run there.
- Done when: the phone tests pass on the new screens. Mac tests: voice 8/8, chat engines 13/13, folders 12/12, code
  chat 32/32, all earlier tests still pass. Phone (2026-12-14): layout 9/9, notes 8/8, chat 6/6, inbox 6/6,
  automatic runs 4/4, voice 4/4 (with the companion stopped mid-test: the memo waited on the phone and was sent when
  the Mac came back).

Found while testing on the phone:
- **macOS privacy prompts freeze the companion.** The folder scan touched `~/Desktop`; macOS held the reading process
  until someone answered a permission prompt on the Mac's screen, so the whole companion stopped answering. The scan
  now never enters Desktop, Documents or Downloads (linking a folder there is refused before touching it), reads
  asynchronously, stops after 4 s and is cached for 10 minutes. Anything else that reads outside the sandbox must
  follow the same rule.
- **Pushes can stop on the phone's side.** Google Play services' connection to Google's push servers went stale after
  a Wi-Fi change: Google accepted every DevOS push, none reached the phone for about an hour, then it reconnected by
  itself. Nothing DevOS can fix; the app shows due notes on Home whenever it's opened, so nothing is missed for good.
- **Voice memos with the Mac away:** the phone no longer waits (it used a 5-minute upload limit even to connect). When
  the Mac isn't live, the memo is saved on the phone at once; connecting gives up after 10 s.
- Open: the test script's own calls to the companion get one ECONNRESET per notes run, at the same step, and not in
  a 45-call probe outside the test. The script retries once; the phone's own calls showed no errors.

## Milestone 12: tasks in real projects (asked 2026-12-16, for a field test)
The developer wants to use DevOS on their actual projects, not the sandbox.
- **Opt in per project, from the phone:** link the project's folder (as for "Look in the code"), then turn on **Tasks
  can work here** (a confirm dialog says what it means). Only then can tasks run for it; a folder linked without the
  switch stays read-only. A project with a sandbox copy keeps using the sandbox.
- **Same isolation as the sandbox:** each task gets its own git worktree (under the sandbox's `.devos-worktrees`) on
  its own branch `devos/<id>`, made from the branch the developer's checkout is on. The checkout changes only when the
  developer taps Merge (locally, as before: it refuses if the checkout has uncommitted changes in the same files).
- **Stricter in real projects:** pushing, deploying and publishing are refused outright (as in automatic runs), and the
  task is told so. In every task, reading or changing secret files (.env, keys) is refused before it runs, and a
  command that names one asks on the phone. Untracked files (.env, node_modules) are not in the task's copy.
- **Edits in the task's own copy no longer ask** (every task, sandbox too): it's on its own branch and nothing merges
  unreviewed. Commands outside the remembered list still ask.
- **The project's own CLAUDE.md is followed:** it's added to the task's instructions. Project settings
  (`.claude/settings.json`) are still not loaded, so a repo's own allow rules and hooks can't bypass DevOS's checks.
- Mac test (2026-12-16, throwaway repo, one Haiku task about $0.003): real-project 16/16. Still passing: memory 9/9,
  review 15/15, code chat 32/32, terminal 21/21, automatic runs 49/49, leave.

## Milestone 13: unfinished work from Claude Code sessions (asked 2026-12-16)
"I asked yesterday how long a Microsoft Bookings chatbot would take, and I might forget that session": DevOS reads the
developer's own Claude Code sessions on the Mac and says what's unfinished, on Home, with a daily reminder.
- **Read-only, from Claude Code's transcripts** (`~/.claude/projects`): sessions from the last week, once quiet for 20
  minutes; only what the developer typed and Claude's last answers. DevOS's own sessions (SDK) and its task copies are
  skipped. A session is read again only when it grew.
- **Haiku sums each one up** into at most 2 pieces of unfinished work: what it is, its state (asked, planned, half
  done, built but not shipped, blocked), where it stands and the next step. A newer session on the same work replaces
  the older item. The folder's git state is added (uncommitted, not pushed), read without locks; folders macOS guards
  (Desktop, Documents, Downloads) are never read.
- **Phone:** "Unfinished" on Home (4, then See all), a page by project, and a sheet per item: where it stands, next,
  git state, the `claude --resume` command to copy, and Keep as a note (a note with its own reminders), Not now (a
  day), Done, Not work.
- **Reminder:** one push a day after 9:00 (never in quiet hours) listing what's unfinished; tapping it opens the page.
- Mac test (2026-12-16, made-up transcripts, about $0.002): work 16/16. First real run: 39 sessions from the last week
  gave 60 items over 10 projects, about $0.05 of Haiku (estimate from the SDK's reported cost).
- Known: a session started in one folder but about other work (a résumé edited from taxi-pay-server) is filed under
  that folder's project.

## Milestone 14: Claude Code sessions running on the Mac, live on the phone (asked 2026-12-16)
"If I have several sessions running, for one project or the same one, show them on the dashboard as running, so I
can open one and check its activity."
- **Found every 10 s, read-only:** the running `claude` processes (terminal, or an editor like Cursor or VS Code)
  and their working folders (`lsof`), then that folder's newest transcripts in `~/.claude/projects`, one per process
  there. DevOS's own sessions (anything under the companion) and its task copies are left out.
- **State from the transcript's last entry:** Working (after your prompt or a tool's result), Running a tool,
  Waiting for you (its turn ended, or a tool quiet for 45 s with no command of its started still running: most likely
  a permission prompt), Idle (your turn, quiet for 30 min). An agent or web tool counts as running for up to 10 min.
- **Phone:** each session is a row at the top of Home's "Active" (project, state, terminal or editor). Tapping it
  opens its activity: your prompts, Claude's answers, each tool call and the first lines of its result (red when it
  failed), refreshed every 3 s and following the newest step; the resume command to copy. Answering it stays at the
  Mac. Changes reach the phone as a passing event (not kept in the event log).
- Mac test (2026-12-16): live 10/10, including the two sessions really running (this one in a terminal, one in
  Cursor). Phone: both rows on Home; this session's activity shown as it ran.
- Known: several sessions in one folder are matched to that folder's newest transcripts by start order, so two
  started at the same moment could swap.

## Rules that carry over from the spikes
- Network servers bind to the Tailscale address (or 127.0.0.1), never `0.0.0.0`; anything that can run commands needs a token.
- Shells and agents started by the companion get no `CLAUDE*` variables from its own environment.
- After `npm install`, node-pty's `spawn-helper` needs `chmod +x` (milestone 5).
- Usage and cost figures are estimates and are labelled as such.

## Milestone 15: field-test fixes (asked 2026-12-16)
From the first day on real projects:
- **All projects linked:** "Link all" (Projects page) links every git repository in the home folder, one project per
  repository (its worktrees and clones with the same origin are one project), with "Tasks can work here" on.
  Toolchains (the Flutter SDK) are skipped; Desktop, Documents and Downloads are never read.
- **Continue a Claude Code session from the phone:** the live session page (and Unfinished work) has a box to type or
  talk. A fork of the conversation runs as a task in the session's own folder: edits allowed, risky commands ask,
  push/deploy refused, secrets unread, DevOS commits nothing, and it never runs by itself. Refused while the session
  is busy at the Mac, or while another continued one works in that folder. Tested: `scripts/continue-test.ts`.
- **The + sheet after a voice memo stays open:** the words come back, then what it looks like, with buttons: Fix it /
  Start task (in the project), Continue task, Chat, Keep as note, Discard. Nothing is filed until you pick (a held memo
  left unpicked waits in the Notes inbox).
- **Chat: "Build it"** below a note's conversation starts the task with the note and the conversation; the chat no
  longer says it "can't access" the code when asked to implement.
- **Typing:** the mic slides away and Send slides in while the keyboard is up, and back after.
- **Away mode on battery:** works with the lid open (macOS always sleeps a closed Mac on battery), warns at 30 %,
  ends at 20 %. Unplugging no longer ends it.
- **Sleep and Shut down from the phone** (Your Mac sheet), each confirmed. Shutting down needs macOS's one-time
  Automation permission for System Events, given at the Mac.
- Fixed: the live sessions check crashed every 10 s on transcripts whose message content is a plain string.
- **Voice was slow, not broken:** gemini-4-hydrogen's default thinking (about 1,800 tokens) made a 43 s memo take 26 s
  to over 170 s, with no error or "busy" answer, and the same request varied from 9 s to over 90 s. Now: thinking
  "low", and hedged requests (a second copy at 12 s, gemini-transcribe-1 at 25 s, first good answer wins). Three runs
  after the change: 9 s, 9 s, 7 s. Upload size made no difference (WAV and AAC timed the same).
- **"Can't continue on your current sign-in"** is the API refusing a session begun under another sign-in
  (`stored_login_refused`). Continue from the phone always runs a copy (like `/fork`). On a sandbox copy of a refused
  session, both a plain resume and a copy answered under the Mac's Claude Code sign-in (the refusal came from the
  editor extension's sign-in). Continuing a long session re-sends its history: that small one cost about $0.61 a
  message (SDK estimate).
- **Gemini's free tier is 20 requests a day per model** (Google's 429: `GenerateRequestsPerDayPerProjectPerModel-FreeTier`,
  limit 20 for gemini-4-hydrogen). An afternoon of testing used it up. The cost shown per memo was the paid list price;
  nothing was charged.
- **Whisper on the Mac is now the first engine** (`brew install whisper-cpp`, model
  `companion/data/whisper/ggml-large-v3-turbo-q5_0.bin`, 574 MB, untracked). Free, no limit, nothing leaves the Mac.
  The 43 s memo: 3.6 s once warm (13 s on the first run, loading the model). A little less exact than Gemini's best
  ("Flutter app" heard as "letter-up"); project names go in Whisper's prompt as hints. Gemini is the fallback.
  `DEVOS_STT=gemini` turns Whisper off.
- **Memos stream while you talk** (the + sheet's voice notes): the phone sends 2 s pieces of PCM, the Mac cuts about
  every 10 s at a pause and shows the words as they come. With Whisper the whole memo is transcribed once more at the
  end for the final words (parts lose context and were less exact): 4.1 s after stop for the 43 s memo, with the
  words on screen while talking. The phone also writes the whole memo to a WAV file; if the stream doesn't get through
  it's sent whole and takes the item over. Tested: `scripts/voicelive-test.ts` (13/13).
- **Sessions that stopped at the Mac no longer spin on the phone:** a transcript ending on a slash command (`/usage`,
  `/compact`), an interrupt or a compaction summary read as "Claude is thinking" for 5 minutes (14 of the developer's
  transcripts end that way). Now that's "waiting for you" (idle after 30 min). The phone also reloads the session list
  when it wakes, and Home leaves out idle sessions (editor tabs left open). Tested: `scripts/live-test.ts` (14/14).
- **"Build it" in a chat stays in the chat:** the task's steps show live below the conversation, like Claude Code
  (● the step, ⎿ what came back), with Allow / Deny, then the summary, a follow-up box and Review changes. The task
  page folds its long prompt to 3 lines, and Claude's text is shown formatted; the final summary isn't repeated.
- **Sync: tasks no longer depend on the replay alone.** A reconnect replays the latest 2,000 events, so older tasks
  and their steps could be missing on the phone, and a task removed on the Mac stayed there. Now the phone reloads the
  Mac's tasks and open questions on every reconnect and when it wakes, and a task's whole log loads when it's opened
  (`GET /api/tasks/:id/events`). Tested: `scripts/sync-test.ts` (7/7).
- **Notifications in the app:** every notification is also kept on the Mac (`notices`, 30 days, `GET /api/notices`)
  and sent as an event. A bell beside the connection chip shows them, with a badge for ones not seen yet (kept on the
  phone); a new one pops up at the top over any page for 5 s, and tapping opens what it's about.
  Swipe one to remove it, or Clear all (confirmed): both remove them on the Mac too.
- **A finished or failed task rings with DevOS's own chime** (`res/raw/devos_done.ogg`, made with ffmpeg) on a new
  "Task finished" channel (high importance: pops up and sounds with the screen off). Questions keep the phone's own
  sound; automatic runs and usage stay quiet. `POST /api/push-test {sound: 'done'}` plays it.

## Milestone 16: the ingestor (asked 2026-12-16)
Work that lives in another system comes into a DevOS project by itself. A **source** is an adapter with a schedule
and a project (`companion/src/ingest.ts`, adapters in `companion/src/sources/`). CutCRM is the first.

- **CutCRM** (read from the CutCrm-Frontend code): sign in with `POST /api/TokenAuth/Authenticate` and an
  `Abp-TenantId` header (the organization comes from the email); open activities assigned to you from
  `Activity/GetAll?AssignedToUserId=&ActivityStatus=0`; `@Name` mentions in an activity's notes from
  `/api/notifications?type=activitycomment`; the notes thread from `ActivityComment/GetListByActivityId`. The deadline is
  `originalDueDate` (the CRM moves an overdue activity's `date` to today every day). The login is in the Keychain
  (`dev.devos.cutcrm`, account = email); the token only in memory.
- **Every 4 hours** (and "Pull now"): new activities in, changed ones updated (their assessment redone), ones no longer
  open there closed here. Only the chosen types (Dev, Support) come in.
- **Each new activity is assessed** by Claude reading the project's code (read-only, the chat's code guard), one at a
  time, soonest deadline first: what's asked, built / partly / not built, what's wrong, how to fix it, effort, and a
  priority. The deadline sets the priority (overdue or today 1, under 3 days 2, under 2 weeks 3); Claude's reading
  breaks ties and may raise it. A real assessment took 78 s and about $0.016 (SDK estimate).
- **On the phone:** the project page has Activities (open, urgent, to assess). The list is sorted by priority and
  deadline; long-press selects (Select all) to build, background, assess again or mark done. An activity's page shows
  what was asked, the CRM notes, the assessment, the build's live progress, a background switch, Build now, Mark done,
  and "Done in CutCRM" (confirmed: it sends the activity back with status 1 and its project stages unchanged).
- **Background:** the build waits for an automatic run (when usage has room) and asks on the phone when it needs you.
  A finished build moves the activity to review; merging marks it done in DevOS and asks whether to mark it done in
  the CRM too. Tested: `scripts/ingest-test.ts` (13/13).
- **Talk it through** (asked 2026-12-16): each activity has a conversation (a chat with `activity_id`) where the
  developer adds detail or disagrees with the assessment, by text or voice. Claude starts from the activity, its CRM
  notes and the assessment, can look in the code (read-only), takes the developer's word on intent and restates what's
  settled as "**Agreed:**". "Update the assessment with this" redoes the assessment with the conversation; the build
  gets the whole conversation (the latest word wins).
- **Buttons show they're working** (asked 2026-12-17): every button whose action goes to the Mac (`BusyButton`,
  `BusyIconButton` in `phone/lib/busy.dart`) is disabled with a small spinner until the Mac answers, and says what
  went wrong if it fails ("Couldn't reach your Mac", "didn't answer in time: it may still be doing it"). Pickers stay
  open with the spinner until it's done. "Try again" on a memo only shows when there's something to retry.
- **"Don't ask" per project** (asked 2026-12-17), like Claude Code's bypass permissions, on the project page under
  "Tasks can work here" (confirmed when turned on). Its tasks run commands, edit their own copy and write to the temp
  folder without asking. Still asking: the guard's risky commands (rm -rf, reset --hard, history rewrites, secrets)
  and writes outside the task's copy. Still refused: push, deploy, publish. Tested: `scripts/bypass-test.ts` (12/12).
- **"Builds get your .env" per project** (asked 2026-12-18): a copy of the project's `.env` files goes into each build's
  copy (mode 600, kept out of commits through git's exclude), so scripts and tests connect like the developer's own
  runs. Claude still can't open them (the secrets guard). The build is told the data is real: reads and dry runs only,
  explicit go-ahead before writes, messages or charges (an instruction, not a lock). Since 2026-12-18 it is the default for every project (`env_all`), a project's own switch still turning it off. Tested: `scripts/env-test.ts` (9/9).
- **"Don't ask" is the default for every project too** (2026-12-18, `bypass_all`), each project able to turn it off.
  Tested: `scripts/bypass-test.ts` (14/14).
- **Untracked config comes with the .env** (2026-12-18): `google-services.json`, `GoogleService-Info.plist`,
  `local.properties`, `key.properties` from anywhere in the checkout (git's ignored list), so a build can build the
  app like the developer's own checkout. With them given, commands that use those files pass; ones that would show
  their contents (`cat`, `grep`, `head`…) still ask, and the Read tool stays blocked. Tested: `scripts/env-test.ts` (12/12).
- **One page per activity or note** (asked 2026-12-18), like an agent chat in Cursor: the conversation and the build in
  one timeline (build runs as blocks: open while working, folded to one line with its summary once done), one box at
  the bottom with **Ask** (talks; reads the code, changes nothing) or **Build** (starts a build, or tells the finished
  one, with what was discussed since its last run; while it's still working the message waits and goes the moment it
  finishes: `companion/src/session.ts`). The switches (Don't ask, .env, background) and Review changes / Stop / the
  build's own page are in a settings sheet (the tune button); Mark done, the CRM, Assess again in the ⋮ menu. A build
  opened on its own leads back with "Open the conversation".
- **A build from the phone knows what Claude knows at the Mac** (asked 2026-12-19). Measured with
  `scripts/context-parity-test.ts` (Haiku: the same questions in a sandbox checkout and in a worktree of it). Claude
  Code's auto memory and the checkout's `.claude/settings.local.json` (your "don't ask again" rules) already reach a
  worktree: Claude Code finds them through the repository. `CLAUDE.local.md` did not (it is gitignored, so a new
  worktree doesn't have it). DevOS now copies it in and keeps it out of commits (`syncClaudeContext`). After the fix:
  memory, CLAUDE.local.md and the local allow rule all match the checkout. User-scope settings, hooks, skills and MCP
  servers load as at the Mac (the same `settingSources`); this Mac has no local- or project-scope MCP servers.
- **Dependencies come from your checkout** (2026-12-19): its `node_modules` folders (the top one and a monorepo's) are
  cloned into the build's copy before it starts (APFS clone: no download, no extra space; only folders git ignores).
  This used to be a reinstall. Measured: a 242k-file `node_modules` in 44 s. Tested: `scripts/deps-clone-test.ts` (5/5).
- **Testing as at the Mac** (2026-12-19): with the .env given, the build is told to test the developer's way: run the
  tests, start the app or API, use the test accounts and approach from memory and CLAUDE.md / CLAUDE.local.md, and
  create test data with those accounts. Only irreversible things to real data (deleting real records, messaging or
  charging real customers, production settings) wait for a go-ahead. The secrets guard now judges each simple command
  on its own: it asks only when a viewer (`cat`, `grep`, `head`…) is given the secret file, or when the environment is
  printed. It used to flag any command with `.env` and a viewer anywhere, including a heredoc script or `process.env.X`.
  Replayed on the 12 guard asks from past phone builds: all 12 now pass; every "show the secret" case still asks.
  Tested: `scripts/env-test.ts` (14/14).
- **Claude sessions** (asked 2026-12-19: "recent Claude sessions, not prompts"): the drawer's "Claude sessions" page
  lists your Claude Code sessions on the Mac (terminal or editor), open or not, newest first. Each row shows the title,
  the project, what it's doing if it's open, and its last line. Tap a session to read it and continue it. Prompts are
  the second tab. `GET /api/sessions` reads the end of each transcript, and rereads only files that changed (35 ms for
  40 sessions, 2 ms cached). DevOS's own SDK sessions and build copies are left out.
- **Threads and the morning brief** (asked 2026-12-19: "I don't know what task I did … what are the tasks that are not
  done"; "the AI should suggest things, initiate the conversation"). Replaces Unfinished work, which kept at most 2
  items per session from its first and last 14 prompts: on a real 21-turn session it kept 2 of the 22 pieces of work
  (lost: "CloudWatch, later", the health alerts' leftovers, an unconfirmed prune and VACUUM). Now every session the
  developer typed in (last 30 days, then as they change) is read whole by Haiku, in parts of ~28k characters: each
  piece of work is a thread (open, later, done, dropped). A later session that goes on with the same work updates that
  thread: Haiku gets the project's list and names the match (only ids it was shown). A grown session is read from its
  last turn on; a fork's copied lines (`forkedFrom`) are read once, in the parent. What the developer says (phone or
  brief chat) stands until the work moves again in a session. Each morning at 9 (outside quiet hours) Sonnet writes a
  brief as the first message of a chat: what was finished, up to 3 picks (live users and money first, then nearly
  shipped, then deadlines), one forgotten thread. In that chat Claude has three tools and nothing else (an in-process
  MCP server, `permissionMode: dontAsk`): mark a thread, add one, start a build. Phone: Threads (Open / Later / Done by
  day), Today on Home, the brief screen (picks under the brief, text or voice). Measured: about $0.005 (API prices) per
  20-turn session with Haiku. The Mac's Claude Code sessions don't see threads (a SessionStart hook was offered and
  declined for now). Open threads untouched for 2 weeks are kept apart (Threads → Open, "Drop all of these"; the brief
  gives their exact number). A folder that isn't a git repo belongs to the linked folder it's in, else to the folder
  above generic ones (src, dist, server, spike folders). First real read: 100 sessions, $0.42 at API prices (97 read,
  3 not the developer's). Tested: `scripts/threads-test.ts` (21/21 without Claude; 25/25 with `--claude`).
- **Quick questions instead of assuming** (asked 2026-12-20: "I already published the fix, but I haven't told you … have
  a short questions list, yes or no, or I specify the detail"). When only the developer can know whether a thread's next
  step happened (published, deployed, replied, set in a console, tested on a phone), the reader writes a yes/no question
  worded so "yes" means finished; threads read before this got theirs in batches of 40 (Haiku): 128 of ~230 open.
  Yes → done; Not yet → asked again in 3 days; Something else → their words, read by Haiku, update status, what's left,
  the next step and maybe a follow-up question. The brief no longer picks an unconfirmed thread as if it weren't done:
  it asks up to 5 questions first (shown as cards under it), and "Update today's picks with my answers" writes it again.
  Questions are also on top of Threads and in a thread's detail. Tested: `threads-test.ts` 28/28; 37/37 with `--claude`.
- **Priority lists and plans in notes** (asked 2026-12-22: "a priority list for my notes … things to do today and things
  in the planning phase … the AI recognises plans and, if they're one project, merges them, with an option … the
  priority is manual"). Notes go on Today, Next or Planning by hand (long-press, the flag in "Not sorted", or the chips on
  a note), in an order you drag; marking one sets how often it comes back (daily, every 2 days, weekly). The Notes page
  opens on Priorities (By project is the old view); Home shows your Today list, and the morning brief gives it first, in
  your order. `plans.ts`: a Haiku look at open notes when they change (at most every 15 min; $0.003 for 14 notes) marks
  plans (bigger work still being worked out) and suggests merging a project's notes that are parts of one plan; nothing
  merges by itself. You untick any note, then Merge (Sonnet writes one plan keeping every detail; the notes are hidden,
  not deleted, and "Unmerge" brings them back) or Keep separate (not suggested again). Tested: `plans-test.ts` 10/10;
  17/17 with `--claude`.
- **Due and overdue** (asked 2026-12-22: "does the system know what things are due that have not been done?"). One
  list across threads, notes and CRM activities (`due.ts`, `GET /api/due`). The session reader now records a date named
  in a turn ("closes Jan 10", "by Friday", worked out from the turn's date, its weekday given so the model doesn't do
  calendar sums); threads read before, and notes new or changed, get theirs from a Haiku pass (40 to a call). A date
  found this way is unconfirmed: the phone asks Right / Change date / No deadline. Their own date, or "no deadline",
  stands until a later session names a new one. CRM deadlines are the CRM's. Home shows a Due card (late, today,
  tomorrow; the CRM's late ones as one row), the Due page groups Late / Today / Tomorrow / This week / Later, threads
  and notes show and edit their date, the morning brief lists what's late or due in 3 days first, and one push goes
  the morning before and the morning of. First pass on real data: 5 dates found in threads, none in notes.
  Tested: `due-test.ts` 17/17; 20/20 with `--claude`.
- **Git status from the phone** (asked 2026-12-23: "we can't check git status from the project … is it because I'm on chat
  mode or agent mode?"). It was neither: the project's code was in `~/Downloads`, DevOS had never found it, and the chat
  said it had "no code on this Mac". Now DevOS reads git itself (`git.ts`) and gives it to every chat, for its project and
  up to three projects named in the message ("taxi pay server" works): branch, uncommitted files, commits on no remote on any
  branch, stashes. It takes about 66 ms, 3 s at most. A chat answered by Gemini gets counts only, no file names or commit
  titles. A project's folder is the linked one, else the one the developer's own sessions used, else one with its name in
  the home folder or `~/Code`. When DevOS can't use it, the chat and the project's page say where it is and why: in a folder
  macOS guards (named, never touched, ADR 0006; with the `mv` command to run at the Mac) or not a git repository. A
  folder without git can now be linked for reading; tasks still need git. The project's page has a git card
  (`GET /api/projects/<name>/git`). Also fixed: a branch name with a dot was cut short in the threads' git state.
  Tested: `git-test.ts` 28/28; 31/31 with `--claude`; `phone/test/git_card_test.dart`. Not run on the real phone yet.
- **DevOS checks by itself whether something is done** (asked 2026-12-27: "it keeps showing tasks I already finished … just
  check the code", ADR 0027). Open threads, notes, reminders and client activities are looked up in the code and git, in
  the background, before they are listed as due, pushed or put in the brief. Done: closed, with the commit or file as
  evidence and Undo. On a branch only: "Built, waiting for your review", apart from what's due. Partly: says what's left.
  Code done but a step by hand left: only that is asked, and for a test, how they want to test it. A small model looks,
  DevOS verifies the evidence, a stronger model must agree before anything closes; again only when the item or the
  project changed; at most 60 looks and $2 (API prices) a day. New page "Checked by DevOS" (menu, and a card on Home). Chats, builds and the
  brief no longer ask whether code is done. Tested: `checks-test.ts` 49/49, `ideas-test.ts` 28/28 (it makes its own `project-a` now), 4/4 with `--claude`; two of DevOS's own notes with the real
  models, on a copy of the records;
  `phone/test/checked_test.dart`. Not run on the real phone yet.
- **Buttons instead of typed answers** (asked 2026-12-23, ADR 0019). A push, deploy or publish in a chat shows a card, as in
  builds: what it does, the whole command, Not now / Deploy. The same reply goes on after the tap. Questions Claude ends a
  chat reply or a build with come with 2 to 4 answer buttons. In Auto, "deploy it" uses the Mac's usual model. The guard
  now catches a push or deploy joined to another risky command, which "Don't ask" let through before.
  Tested: `go-ahead-test.ts` 15/15; `phone/test/choices_test.dart`. Not run on the real phone yet.
- **A Reminders page** (asked 2026-12-24: "a separate reminder place where I can put those", not a project folder). Type
  anything, give it a date if it has one, tick it when done; it comes back daily to monthly, with its own "Reminder"
  notification. Under them, threads and notes due in the next two weeks. A reminder is stored as a note of kind
  `reminder` with no project, and is left out of the Notes page and of what chats, the sorter, plans and the brief read
  as notes (dates still show as due). Tested: `phone/test/reminders_test.dart`. Not run on the real phone yet.
- **Embedded preview and tuning** (asked 2026-12-25: "configuring and picking things to see what I like and what I don't
  like", "embedded"; ADR 0039). Web apps from Preview open inside DevOS, on the phone and in the Mac app (a new button in
  its toolbar); "In browser" stays. Say "let me tune the driver page" in a chat or a build: a card appears, and opens the
  real page with controls beside it (color knob, sliders, samples to like or skip, sections to drag). "Original" compares;
  "Keep this" sends the exact values to Claude, which writes them into the code. Web apps only.
  Also fixed: a dev server you started yourself now reaches its backend from the phone; a dev server just started could be
  missing from the next scan.
  Tested: `tune-test.ts` 34/34, and 4/4 with `--claude`; `preview-test.ts` 28/28; `phone/test/tune_test.dart`;
  `tune-phone-test.ts` 12/12 on the real phone (Galaxy A16). In the Mac app: opening, live changes, "Keep this" and
  Preview were checked by script. Not seen yet: the Mac app on screen or with a mouse (macOS lets the test take neither
  screenshots of it nor send it clicks).
- **DevOS's own sound for every notification** (asked 2026-12-26: "chime then voice", for everything, also with the app
  open). Until now only a finished task had the chime, nothing had a voice, everything else used the phone's own sound,
  and with the app open there was only a silent pop-up. Now each channel has the chime and then its words: "DevOS needs
  you", "DevOS, task update", "DevOS" (`phone/tool/make_sounds.sh`: `say` and ffmpeg). With the app on screen Android
  shows and plays nothing, so the app plays the channel's sound itself (`Sounds.kt`, `sounds.dart`), once per
  notification, and not while a memo is recorded. Android never changes a channel's sound, so the channels are new ones;
  the app tells the Mac which set it has, and an older app keeps getting the old ones. A batch that ends in the quiet
  hours is now really silent (ADR 0023): it used "Updates", which has a sound.
  Tested: `push-sound-test.ts` 9/9; `phone/test/sounds_test.dart`. Not heard on the real phone yet.
- **"Needs you" rings long and loud, and again when missed** (asked 2026-12-31, by voice: the chime was "very short",
  mostly not heard). Its own sound only: three rings of 1.5 s, then "DevOS needs you" (5.7 s, was 2 s; -8 LUFS, was -14),
  on a new channel (`devos_needs_you_2`), at the phone's notification volume, so silent mode and Do Not Disturb still
  hold. Missed (DevOS not opened on the phone since, and what it asks still open), it rings again 3 and 10 minutes after
  the first, at any hour, once per build or chat; not for the lists DevOS repeats anyway (due, unfinished work, waiting).
  The ring stops when a voice memo starts.
  Tested: `push-sound-test.ts`; `phone/test/seen_alerts_test.dart`; an emulator with real pushes. Not heard on the real
  phone yet.
- **"Needs you" says what it needs** (asked 2026-12-28: "it's already built, and I'm not seeing what it needs me for"). A
  note whose reminder went off was listed as a plain row, also when its build had ended. Now its card says which it is
  (a question, review and merge, a clash with newer work, nothing to merge, is it live, stopped), shows what Claude asked
  or left to do or test, and has the button for it. Read from the build's last report and git without a model
  (`nextstep.ts`); git is looked at in the background. The same card is on the note's page. A clash can be handed to
  Claude, there and on the review page. A note isn't due while its build runs, and is sent to the phone again when its
  build starts, ends or is merged. Tested: `next-step-test.ts` 18/18; `phone/test/next_step_test.dart`. Not run on the
  real phone yet.
- **Finished work asks for its next step, and DevOS installs itself** (asked 2026-12-28: "that task just finished … but I
  haven't seen the UI updated", ADR 0029). "Waiting for you" lists finished builds not kept yet, in every project (Keep,
  or Have Claude fix it when it clashes), and DevOS's own apps when their code is newer than what is installed. One line
  at the top of the desktop and on Home has the button. "Keep and install" merges, builds the Mac app and the phone's; the
  Mac app then offers a restart, and the phone fetches its app from the Mac. Reminders repeat until it's done; macOS
  notifications while DevOS isn't in front, and a number on the Dock icon.
  Tested: `waiting-test.ts` 42/42; `phone/test/waiting_test.dart`; with real builds (`apps-serve.ts`) the Mac app reported its
  version and was reopened, and the phone app updated itself on an Android 14 emulator, keeping its pairing. Not run on the
  real phone yet, and a macOS notification hasn't been seen on screen.
- **A switch between two Claude accounts** (planned 2026-12-17, asked 2026-12-29, ADR 0036). Both stay signed in on the Mac,
  each in its own Claude Code folder. The Claude usage page shows both with what they have used, and Switch picks the one
  DevOS uses; it never switches by itself. What is running finishes where it started; a build continued later goes on in a
  copy of its conversation. Also fixed: work stopped by the limit didn't go on after changing account, because a session
  nothing has used yet has no reset time and was taken for "no reading".
  Tested: `accounts-test.ts` 19/19; `phone/test/accounts_test.dart`; `autorun-test.ts` 51/51. With the two real
  accounts (`accounts-live-test.ts`): both stay signed in, each one's usage is read, and a build goes on after a switch
  back. The second was at its limit, so an answer from it hasn't been seen yet. Not run on the real phone yet.
- **The end-of-day summary** (asked 2026-12-26: "I don't know what task I did, what I didn't", ADR 0043). At 9 pm, with a
  notification, a chat Claude starts: finished, started and not finished (that day's only), anything else, from the
  records DevOS has. Code sorts the records, Claude only words them, so an unmerged build is never "finished" and nothing
  finished or started is left out. A correction typed or spoken rewrites the summary and marks the record. On Home once
  written, on Threads always ("Write now"), with every earlier day (`daysummary.ts`, `phone/lib/day_screen.dart`). Also
  fixed: with no Claude Code sessions folder on the Mac, the threads' scan stayed "busy" for good after its first run.
  Tested: `daysummary-test.ts`, also with `--claude`; `phone/test/day_test.dart`. Not run on the real phone yet.
- **A Done button, and automatic cleanup** (asked 2026-12-24, ADR 0044). Done on every open note and finished build: one tap, both
  leave the lists, reminders stop, and the build's copy is removed; unmerged changes ask first (merge, keep the branch,
  throw away). Finished notes are behind the "Done" filter. The Mac removes copies of merged and done builds by itself,
  and of quiet ones after 3 days (the branch stays; the copy comes back on a follow-up). "Your Mac" shows what is
  left and why, with "Clean up now". A finished run now reads "Finished"; "Done" is your word.
  Tested: `cleanup-test.ts` 32/32; `phone/test/done_test.dart`. Not run on the real phone yet.
- **Photos, videos and files in every message, and a build page made for reading** (asked 2026-12-30, ADR 0045, 0046). A
  paperclip in every box where you write to Claude or write something down. Files go to the Mac first, in pieces, wait on
  the phone when it's off, and Claude opens them from there; of a video it gets stills. On a build's page the log has the
  room: one bar on top, questions folded into a slim bar, both bars away while you scroll up, and a full-screen button.
  Tested: `files-test.ts`, also with `--claude` (a chat and a build read a picture); `phone/test/files_test.dart`,
  `phone/test/build_page_test.dart`; on an Android 14 emulator (`files-phone-test.ts`) a photo and a PDF, picked in Android's own
  pickers, arrived whole. Not run on the real phone yet, nor the Mac app's file picker, nor the updated steps in
  `phone-test.ts` and `phone-parity-test.ts`.
- **Notifications start with the voice** (asked 2027-01-01: "remove the ringing before saying devos update notification",
  for all three sounds). The chime and the long ring of "Needs you" are gone: "DevOS needs you" (1.2 s, as loud as
  before), "DevOS, task update" and "DevOS", also with the app open. New channels (`devos_needs_you_3`, `devos_task_2`,
  `devos_updates_2`), so what was changed for the old ones in Android's settings is back to the default. "Needs you" still
  sounds again when missed. Tested: `push-sound-test.ts`, `phone/test/sounds_test.dart`. Not heard on the real phone yet.
