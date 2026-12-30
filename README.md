# DevOS

A personal development OS: Claude Code agents run on my Mac, in my real projects, and I run the whole day from my phone. I start and steer work, answer the agent's questions, review and merge, talk ideas through by voice, and pull work in from other systems. It keeps going while I'm away.

- `companion/`: TypeScript/Node service on the Mac. It drives the installed Claude Code through the **Claude Agent SDK** and serves the phone over its own built-in Tailscale machine (ADR 0014).
- `phone/`: Flutter app (Android first; the iPhone build compiles).
- `docs/`: the spike summary, 14 architecture decision records and the build plan (16 milestones).

## What makes it different

Claude Code already has ways to reach a session from elsewhere. DevOS is built around something else: a whole working day across many projects, run from a phone, on my own machine.

- **My Mac, my real projects.** Builds run in the projects I actually work in (33 linked at once, one per repository), with their own tools, dependencies and, by per-project choice, their `.env`, so scripts and tests connect exactly as they do when I run them. Each build still works in its own git worktree and branch, and nothing reaches my code until I tap Merge.
- **Every Claude Code session I have open, in one place.** Sessions in my terminal and in my editor show up on the phone with what each is doing (working, running a tool, waiting for me, idle). I can continue any of them from the phone, as a copy that leaves the original untouched.
- **Work comes in by itself.** An ingestor pulls work from other systems on a schedule. The first adapter reads my CRM: activities assigned to me or mentioning me arrive every 4 hours, each is assessed by Claude against the code (built? partly? what's wrong? how to fix?) and ranked by deadline. I can talk it through, build it, and mark it done back in the CRM.
- **Talk it through, then build what we agreed.** Each note and each activity is a working session with two sides: a **Chat** with a Claude that reads the code but changes nothing, and the **Build** that does the work. A switch moves between them. "Build what we agreed" sends the conversation to the build, and I decide the scope.
- **Voice first.** A memo streams to the Mac while I talk and is transcribed there with Whisper (free, private, no daily limit). A Haiku router reads it as a fix, a task, a follow-up or a note, and offers the right buttons. Nothing starts without a tap.
- **Unattended, with guard rails.** Per project, builds can skip permission prompts ("Don't ask"), while a guard hook still asks before risky commands (`rm -rf`, `git reset --hard`, history rewrites, secrets) and refuses push, deploy and publish everywhere. Automatic runs fit the work around my plan's 5-hour and weekly resets. Away mode keeps the Mac awake on power or battery, survives a companion restart, and the phone can put the Mac to sleep or shut it down.
- **A phone that stays in sync.** Every change is a numbered event. The phone replays what it missed after sleeping, applies events even when they arrive out of order, and reloads tasks and questions on reconnect. Questions from the agent reach the lock screen as push notifications, and a finished task rings with its own chime.

## What it does

- **Tasks and builds.** Each one is a streaming Agent SDK session in its own worktree and branch, so parallel agents never touch each other or my checkout. Its steps stream live to the phone, Claude Code style (● the step, ⎿ what came back), with a follow-up box (typed or spoken) and Stop.
- **Questions from the agent.** Permission requests wait in a durable queue and appear on Home, on the task, and under the conversation, with Allow, Deny, and "Allow, and don't ask again in this project". A request can wait 10+ minutes for an answer.
- **Review and merge.** A finished build shows its diff and whether it merges cleanly. Merging builds the commit with `git merge-tree` + `commit-tree` and moves the branch only by fast-forward, so no checkout is touched and git refuses to overwrite uncommitted work.
- **Activities from other systems.** Sources are adapters with a schedule and a project (`companion/src/ingest.ts`, `companion/src/sources/`). New items are assessed one at a time, soonest deadline first; changed items are reassessed; items closed at the source close here. The phone lists them by priority and deadline, with multi-select to build, background, reassess or mark done.
- **Live Claude Code sessions.** Found from the running `claude` processes and their transcripts. Each one can be opened to read along, and continued from the phone.
- **Notes.** Typed or spoken thoughts are filed under a project with a guessed urgency and reminders. Each note can become a chat (optionally reading the project's code) and then a build. A swipe left deletes one, after asking.
- **Unfinished work.** Haiku sums up where my recent Claude Code sessions stand (next step, git state), so nothing half-done gets forgotten.
- **Usage.** 5-hour and weekly plan usage from `rate_limit_event` and the usage call, per-task tokens from `modelUsage`, and warnings at 70% and 90%. Every projection is labelled as an estimate.
- **Notifications.** Push through Firebase Cloud Messaging, plus an in-app bell with a history (swipe to remove, clear all) and a banner that pops in over any page.
- **Phone terminal.** A PTY plus a server-side headless xterm screen model, so reconnecting shows the exact screen.

## How I built it: spike first, with Claude Code

Claude Code writes most of the code; I set the direction, review and decide. The project followed four steps.

### 1. Spikes before any product code (2026-12-07 to 12-13)

Twelve throwaway experiments, each answering one risky question with real runs and measurements:

| # | Question | Answer |
|---|---|---|
| 00 | Does the toolchain work (Agent SDK driving the installed `claude`)? | **Yes**, via `pathToClaudeCodeExecutable`, across a wide range of versions. |
| 01 | Can code start, stream, follow up, resume, interrupt and meter a Claude Code session? | **Yes**, all 7 points, including resume from a new process. |
| 02 | Can permission requests and questions be shown elsewhere and answered later? | **Yes**, even after 10-minute waits. The one exception is "deny with a redirect message". |
| 03 | Can plan usage and per-task tokens be read automatically? | **Partly.** 5-hour and weekly % with no model call, but the fresh sources are coarse and the precise ones lag 30+ min. |
| 04 | Can two agents work in parallel git worktrees? | **Yes.** No interference. Conflicts appear at merge time, and an agent resolved one correctly. |
| 05 | What stops a background companion while I'm away? | **Four things:** a restart's disk password, Docker's admin password, privacy-protected folders (silently denied), launchd's bare PATH. |
| 06 | Can the Mac keep working with the lid closed? | **Mostly, on power.** `caffeinate -s` keeps a closed Mac working; a running `claude -p` doesn't keep it awake by itself. |
| 06b | Can permissions be pre-approved before leaving? | **Mostly, for familiar work.** A permission memory covered 12 of 14 requests; Claude Code's wildcard suggestions needed a guard hook (they would allow `--amend`). |
| 07 | What happens when the network drops mid-task? | **Partly.** Retries ride out about 3 minutes, then a clean error; resuming with "continue" finishes the task. |
| 08 | Can the phone reach the Mac reliably over Tailscale? | **Yes, if the app owns liveness.** A sleeping Mac is unreachable and neither side notices on its own. |
| 09 | Can a terminal be used from the phone? | **Partly.** Plain replay breaks full-screen apps; a server-side screen copy is exact. |
| 11 | Can a cheap model route prompts, and how to keep context small? | **Yes.** Haiku with JSON output: 20/20 twice, about 3 s, about $0.0005 per prompt. A handoff summary into a fresh session beat `/compact` (4.4 s vs 9.7 s). |

Spike 10 (voice) was skipped by decision. The full summary, with open questions and design consequences, is in [`docs/SPIKES_SUMMARY.md`](docs/SPIKES_SUMMARY.md).

### 2. Decisions written down

Each finding became an architecture decision record ([`docs/adr/`](docs/adr), 14 in all): use the installed Claude Code rather than a bundled binary, approvals through a durable queue, one worktree per agent, a guard hook behind pre-approval, offline pause and resume, a Haiku router with handoff sessions, and more. The agent follows them, and a change of direction needs a new ADR rather than a silent change.

### 3. Milestones with a "done when" test

[`docs/BUILD_PLAN.md`](docs/BUILD_PLAN.md) lists sixteen milestones, each with a concrete check on the real phone, and records what field use showed and changed. For example, milestone 1 was done when a task started from an Android phone over mobile data, streamed live, had one request approved from the phone, and finished, with nothing lost after locking the phone mid-task.

### 4. Tests the agent runs itself

- **Scripted tests per feature** in `companion/scripts/` (27 of them): merging, network outages (through a local proxy), permission memory and guard, "Don't ask", `.env` for builds, automatic runs, notes, the ingestor, live sessions, streamed voice, sync after reconnecting, usage, terminal and chat. Most make no model calls at all; the rest use small Haiku prompts or Whisper on the Mac to keep usage low.
- **On-device tests on a real Android phone.** Claude Code runs `phone-test.ts` over wireless adb. It reads the screen with uiautomator, taps with `adb input` and saves screenshots, and those screenshots get reviewed rather than only the pass list. These tests found real bugs: a button hidden under Android 16's navigation bar, the keyboard covering the terminal's key bar, and a crash when closing a terminal.

The project's `CLAUDE.md` sets the agent's working rules:
- builds work in real projects only in their own worktree and branch, and ask on the phone before each push or deploy (refused when nobody is watching);
- Claude Code building DevOS never touches my real projects (tests use throwaway repositories);
- it asks before changing machine settings;
- servers bind to `127.0.0.1` or the tailnet, with a token on every request;
- secrets stay in the Keychain;
- tests keep Claude usage small;
- when Claude Code's real behaviour differs from its docs, the difference gets written down.

## Run it

- Companion: `cd companion && npm install && npm run dev` (needs Claude Code installed and signed in).
- Voice: `brew install whisper-cpp` and a Whisper model in `companion/data/whisper/` (Gemini is the fallback).
- Phone: `cd phone && flutter run`.

Personal project, built for my own workflow on macOS and Android.
