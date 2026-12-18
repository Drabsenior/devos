# Mobile parity investigation (2026-12-18)

Why DevOS on the phone does less, and less reliably, than Claude Code on the Mac. Each finding was reproduced or read
from the companion's own records (the `events`, `tasks` and `approvals` tables, Claude Code's transcripts), not guessed.

Versions: Claude Code 2.1.352, Agent SDK 0.3.346, phone app built 2026-12-18.

## Diagnosis

| # | Issue | Root cause (evidence) |
|---|---|---|
| 1.1 / 1.2 | Phone builds ask instead of acting, and do worse work | **Not the same Claude.** `config.ts`: `MODEL = DEVOS_MODEL ?? 'haiku'` and the LaunchAgent sets no `DEVOS_MODEL`, so every build and chat ran on **Haiku** at the default effort. The Mac runs **Opus at xhigh** (`~/.claude/settings.json`: `model: opus`, `modelSettings[...].effortLevel: xhigh`). Builds also pass `settingSources: []` (the SDK's isolation mode): no `~/.claude/CLAUDE.md`, no user or project settings, no permission rules, no hooks. A build in a sandbox project gets no `systemPrompt` at all, so not Claude Code's prompt. DevOS's own added rules push it to stop: "install them (that asks the developer)", "if a step needs secrets, skip it and say so". Recent results end in questions: "Should I go ahead?", "I haven't run `npm install` without your approval", "Which element is blinking? I can't tell from the code". |
| 2.1 | App flashes old data on opening | **A cold start replays the whole event history and draws every step.** The phone starts with `lastId = 0` (never saved), so the Mac replays every stored event (2,417: 148 task snapshots, 268 usage readings, 166 activity events…). `_onMessage` calls `notifyListeners()` on each one, and `_tick` once a second. Reproduced with a screen recording of a cold start: between 2.5 s and 4.5 s the dashboard cycled through Session 13 % → 84 % → 0 % → 5 % → 36 %, Tasks "None" → "1 running" → "4 to review" → "6 to review", with old Active items, while the chip already said "live". The fix made from the phone (task b86bb7b7: rebuild at most every 100 ms during the replay) **was never merged** (its branch is unmerged), and it would only have drawn fewer of the old states, not none. |
| 3.1 | Stale connection; Stop doesn't stop | **A finished turn with a background command keeps the run open, and Stop only interrupts a turn.** Task 0719d7b7: a Bash command that followed the companion log ran past 2 minutes, and Claude Code moved it to the background. The turn ended (`result` at 08:10:33), but the SDK query stayed open waiting for that background command. DevOS kept the task "running" with no events, flagged it "may be stuck" twice (08:15, 08:28), and the Mac lost the network once (08:24 to 08:26). Stop set `stopRequested` and called `interrupt()`, which has no turn to interrupt and doesn't kill background commands. Nothing happened until the command hit its 30-minute limit (08:40:12). On the phone, Stop is a single POST: if it fails offline, it's lost, and the UI has no "stopping" state. Reconnecting is a fixed 5 s retry that cancels a slow handshake still in flight (the unmerged b86bb7b7 change addressed that part). |
| 6.1 | Latest Mac session missing on the phone | **The Prompts list reads only `~/.claude/history.jsonl`, which only the terminal CLI writes.** In the last 7 days: 23 sessions from the Claude Code extension (Cursor/VS Code), none in `history.jsonl`; 5 terminal sessions, all in it. The extension is where most of the work happens. (Live sessions and Unfinished work read the transcripts directly and do see extension sessions.) |
| 7.1 | Phone asks for permissions the Mac doesn't | **The prompts come from DevOS's own guards, not from Claude Code.** Every approval since "Don't ask" became the default carries a DevOS reason: "this deletes files recursively, so it always asks you" (an `rm -rf` of a temp folder) or "this touches a secrets file" (`ls -la .env`, scripts that load the .env). With `settingSources: []` the developer's own permission rules and auto-mode settings never load. The Mac runs Claude Code's auto mode, where a classifier approves or refuses each action. |
| 4.1 | Voice notes need the Mac | Recording already works offline: a memo waits in the phone's outbox and is sent by itself when the Mac answers. What's missing is a transcript on the phone: nothing can be read or edited until the Mac's Whisper has run. |
| 5.1 | Can't correct a transcript before it's used | The + sheet sends audio; the Mac transcribes and routes it at once. An edit API exists (`/api/inbox/:id/edit`), but it only runs after routing, and the sheet shows no editable text. |

## Fixes

| # | Fix | Tests (Mac) |
|---|---|---|
| 1.1 / 1.2 | Builds and chats run on the Mac's Claude: the model and effort come from `~/.claude/settings.json` unless the phone picks others (drawer → "Claude for builds", or a build's settings), and each build shows what it ran with ("Claude: Opus 5.5 · xhigh effort · auto mode"). Builds load user, project and local settings (so CLAUDE.md, permission rules and hooks) and always get Claude Code's own system prompt. The rule texts that told a build to stop and ask are gone. Background jobs (sorting, summaries) keep a small model. | real-project 16/16 (the build quotes the project's CLAUDE.md), continue 12/12, autorun 49/49 |
| 2.1 | A cold start asks the Mac for no replay (`since=-1`) and loads the current state; until then Home says "Syncing with your Mac…" instead of drawing stale numbers. A reconnect's replay is applied without drawing and drawn once at the end. Redraws from heartbeats happen only when something changed. | sync 7/7 |
| 3.1 | Stop works on a finished turn waiting on a background command: the Claude process is closed (it and its commands end). On a working turn: interrupt, then close if it hasn't ended within 5 s. The phone shows Stopping… → Stopped (or "Stop again"); a Stop made offline is kept and sent on reconnect. A turn that has answered but waits on background commands says so ("answered · background still running") instead of "may be stuck". Reconnect uses backoff (1–15 s) and doesn't cancel a handshake in flight. | stop 14/14 (real runs: Stop ends a run in 1–2 s, no stray processes) |
| 4.1 | With the speech model on the phone (Whisper base, 5-bit, 60 MB; sent by the Mac once, checksum-checked), a memo the Mac can't take is turned into words on the phone, to correct, and saved with its recording. "Notes on this phone" lists them (correct, transcribe, delete). On reconnect the recording goes with the words; the Mac uses them as they are (no second transcription) and a retried upload is still one note. | phone-voice 7/7, voice 8/8 |
| 5.1 | The held memo's words are an editable field. Corrections are what it becomes, whichever button; "Check again what it is" sorts it again with the corrected words; closing the sheet keeps the corrections. | phone-voice 7/7 |
| 6.1 | Prompts read Claude Code's transcripts too (extension and SDK-CLI sessions), merged with the terminal's history, newest first, and watched for changes. Tapping a prompt opens its session, to read and continue it from the phone (⋮ for copy and keep as a note). The session page says up front when it can't be continued (a folder in Desktop, Documents or Downloads, which macOS guards; outside the home folder; gone) and links to what was already continued from the phone. | prompts 14/14, open-session 9/9, continue 12/12 |
| 7.1 | "Don't ask" runs Claude Code's auto mode (its classifier decides each action, as on the Mac). DevOS still asks before push, deploy or publish from a real project, and never shows a secret; it no longer asks about `rm -rf` or reading the .env. With "Don't ask" off, builds ask as before. | bypass 15/15, env 12/12 |

Findings from checking the SDK (Agent SDK 0.3.346, Claude Code 2.1.352), recorded because they decided the fixes:

- Once a turn has ended and a background command keeps the query open, `interrupt()` and `stopTask()` never resolve. Only `close()` ends it.
- `background_tasks_changed` lists every background task still running each time (not a change).
- `permissionMode: 'auto'` works through the SDK: an `rm -rf` of a temp folder ran without a call to `canUseTool`.
- With the user's settings loaded and no model given, the SDK runs Opus 5.5 at xhigh; `effort: 'low'` overrides it.
- Claude Code doesn't load a project's CLAUDE.md for a folder under the system temp folder (`/private/tmp`).
- `history.jsonl` is written only by the terminal CLI; extension sessions are only in the transcripts.

## On the phone

Run on a Galaxy A16 (Android 16) over wireless adb, 2026-12-18, with `scripts/phone-parity-test.ts` driving the app.

| Check | Result |
|---|---|
| Cold start, 3 times, screen-recorded (2.1) | Passed: one "Syncing with your Mac…", then the current state. No old numbers flashed. |
| The picker shows the Mac's model and effort (1.1, 1.2) | Passed: Opus · xhigh, "same as your Mac". |
| Pick Haiku · low on the phone, continue a terminal session (1.1, 6.1) | Passed: the task ran on `claude-haiku-5-5 · low · auto` and wrote the expected file in 10 s. |
| Reset to "Same as Mac" | Passed, in the app and the API. |
| Prompts lists the latest editor sessions (6.1) | Passed. |
| A session in Downloads says up front that it can't be continued | Passed, before anything is typed. |
| Tap a prompt: its session opens with the continue box; ⋮ has Open and continue / Copy / Keep as a note | Passed. |
| "You continued this from the phone" links to the task | Passed. |
| Stop on a working build (3.1) | Passed: stopped 4.3 s after the confirm, no command left running. |
| Stop with the phone offline (3.1) | Passed: "Stop is waiting for your Mac to answer", the Mac kept running, stopped 1.5 s after the network came back. |
| The speech model downloads to the phone and is verified (4.1) | Passed: 40 s. |

Not yet run on the device, because they need someone speaking: an offline voice note transcribed on the phone and synced later (4.1), and correcting a held memo's words before "Keep as note" (5.1). On the Mac, `phone-voice-test.ts` covers the same paths (7/7), and the phone's model gives near-identical text to the Mac's on a sample (1.1 s vs 2.5 s).
