# DevOS

Run Claude Code agents on my Mac and manage them from my phone: start a task, approve what the agent asks for, watch it work, then review the diff and merge, from anywhere.

- `companion/`: TypeScript/Node service on the Mac. It drives the installed Claude Code through the **Claude Agent SDK** and serves the phone over its own built-in Tailscale machine (ADR 0014).
- `phone/`: Flutter app (Android first, iPhone too).
- `docs/`: the spike summary, 14 architecture decision records and the build plan.

## What it does

- **Tasks.** Each task is one streaming Agent SDK session in its own git worktree and branch, so parallel agents never touch each other or my checkout. Output streams live to the phone. Every event has an id, so a phone that slept catches up without losing anything.
- **Approvals from the phone.** Permission requests (`canUseTool`) and the agent's questions wait in a durable queue. The phone gets a push notification (Firebase Cloud Messaging), and I allow or deny with a reason. A request can wait 10+ minutes for an answer.
- **Review and merge.** A finished task shows its diff and whether it merges cleanly. Merging builds the commit with `git merge-tree` + `commit-tree` and moves the branch only by fast-forward, so no checkout is touched and git refuses to overwrite my uncommitted work.
- **Working while I'm away.** A "before you leave" check queues tasks and pre-approves their permissions from a user-wide permission memory. A `PreToolUse` guard hook still makes risky commands ask, whatever the saved rules say (it reads git's real subcommand: `git commit -m "push it"` is fine, `git -C x push` is not). DevOS also keeps the Mac awake while agents work, and pauses tasks when the network drops and resumes them afterwards.
- **Automatic runs before plan usage resets.** Only tasks I put on the list run by themselves. An unattended run is told it is unattended, may not push, deploy, publish or `ssh` at all, and its work is never merged by itself.
- **Notes and voice.** I type or speak a thought. Gemini transcribes it, and one Haiku call with structured output (JSON schema) cleans it up and files it: project, urgency, task or note. It never starts work without a tap.
- **Usage view.** The 5-hour and weekly plan usage from `rate_limit_event` and the usage call, per-task tokens from `modelUsage`, and warnings at 70% and 90%. Every projection is labelled as an estimate.
- **Quick chat and a phone terminal.** The chat streams Claude's reply (about 1–2 s to the first words). The terminal is a PTY plus a server-side headless xterm screen model, so reconnecting shows the exact screen.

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

[`docs/BUILD_PLAN.md`](docs/BUILD_PLAN.md) lists ten milestones, each with a concrete check on the real phone. For example, milestone 1 was done when a task started from an Android phone over mobile data, streamed live, had one request approved from the phone, and finished, with nothing lost after locking the phone mid-task.

### 4. Tests the agent runs itself

- **Scripted tests per feature** in `companion/scripts/`: merging, network outages (through a local proxy), permission memory and guard, automatic runs, notes, usage, terminal and chat. Most make no model calls at all; the rest use small Haiku prompts to keep usage low.
- **On-device tests on a real Android phone.** Claude Code runs `phone-test.ts` over wireless adb. It reads the screen with uiautomator, taps with `adb input` and saves screenshots, and those screenshots get reviewed rather than only the pass list. These tests found real bugs: a button hidden under Android 16's navigation bar, the keyboard covering the terminal's key bar, and a crash when closing a terminal.

The project's `CLAUDE.md` sets the agent's working rules:
- agents it starts work only in a sandbox folder;
- it asks before changing machine settings;
- servers bind to `127.0.0.1` or the tailnet, with a token on every request;
- secrets stay in the Keychain;
- tests keep Claude usage small;
- when Claude Code's real behaviour differs from its docs, the difference gets written down.

## Run it

- Companion: `cd companion && npm install && npm run dev` (needs Claude Code installed and signed in).
- Phone: `cd phone && flutter run`.

Personal project, built for my own workflow on macOS and Android.
