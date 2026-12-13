# DevOS spikes: summary

Spike phase 2026-12-07 to 2026-12-13. Details, raw output and the guesses are in each `spikes/NN-name/FINDINGS.md`.

## One line per spike

| # | Question | Answer |
|---|---|---|
| 00 | Does the toolchain work (sandbox, `tsx`, Agent SDK, installed `claude`)? | **Yes.** The SDK drives the installed CLI via `pathToClaudeCodeExecutable`, across a wide range of versions. |
| 01 | Can code start, stream, follow up, resume, interrupt and meter a Claude Code session? | **Yes**, all 7 points, including a second project folder and resume from a new process. |
| 02 | Can our code catch permission requests and questions, show them elsewhere and answer later? | **Yes**, even after 10-min waits; the one exception is "deny with a redirect message". |
| 03 | Can DevOS read subscription usage and per-task tokens automatically? | **Partly.** 5-hour and weekly % with no model call, but the fresh sources are whole percentages and the precise ones lag 30+ min; per-task tokens from `modelUsage`. |
| 04 | Can two agents work in parallel git worktrees without interfering? | **Yes.** No interference, no slowdown at two; merge conflicts appear at merge time and an agent resolved one correctly. |
| 05 | What stops a background companion while the developer is away? | **Four things:** a restart (FileVault password), Docker's once-per-boot admin password, privacy-protected folders (silently denied), launchd's bare PATH. |
| 06 | Can the Mac stay awake for jobs, lid closed, wake on schedule, be reached asleep? | **Mostly yes, on power.** `caffeinate -s` keeps a closed Mac working; a scheduled wake needs `sudo`; background `claude -p` doesn't keep the Mac awake by itself. |
| 06b | Can permissions be pre-approved before leaving? | **Mostly yes, for familiar work.** A user-wide permission memory covered 12/14 requests; Claude Code's wildcard suggestions need a guard hook (they'd allow `--amend`). |
| 07 | What happens when the network drops mid-task? | **Partly.** Retries ride out < ~3 min; then a clean `ENOTFOUND` error after ~200 s; resuming with "continue" finishes the task. |
| 08 | Can the phone reach the Mac reliably over Tailscale? | **Yes for v1**, if the app owns liveness: a sleeping Mac is unreachable and neither side notices; Android Chrome sometimes drops the stream for good. |
| 09 | Can a terminal be used from the phone and survive disconnects? | **Partly.** It works with a key bar; plain replay breaks full-screen state and replays terminal queries; a server-side screen copy is exact; two viewers fight over the size. |
| 10 | Voice notes → structured items? | **Skipped** by the developer's decision: Gemini API for transcription, untested (ADR 0013). |
| 11 | Can a cheap step route placeless prompts, and how to keep context small? | **Yes.** Haiku with JSON output: 20/20 twice, ~3 s, ~$0.0005 per prompt (estimate); keyword rules 13/20. A handoff summary into a fresh session beat `/compact` (4.4 s vs 9.7 s, smaller context). |

## ADRs

| ADR | Decision | Status |
|---|---|---|
| 0001 | Use the installed Claude Code, not the SDK's bundled binary | Accepted |
| 0002 | Approvals go through a durable queue | Accepted |
| 0003 | Agent adapter: one streaming session per agent, with our own session record | Accepted |
| 0004 | Usage data from several sources, freshest first | Accepted |
| 0005 | One worktree and branch per agent task; merges through a merge worktree | Accepted |
| 0006 | Companion runs as a LaunchAgent; "at the Mac" states and the before-you-leave check | Accepted |
| 0007 | Keep-awake assertion while agents run, and away mode | Accepted |
| 0008 | Pre-approval from the user-wide permission memory, with a guard hook | Accepted |
| 0009 | Network outages pause agents; the companion resumes them | Accepted |
| 0010 | Tailscale for the phone link; the app owns liveness and reconnects | Accepted |
| 0011 | Phone terminal is a fallback view; the companion keeps a screen model | Accepted |
| 0012 | A Haiku router suggests where new prompts go; finished tasks hand off to fresh sessions | Accepted |
| 0013 | Voice notes: Gemini API transcription, Claude turns transcripts into items (untested) | Accepted |

## Open questions
- **Real-world accuracy of the router** on the developer's own phone and inbox prompts (shadow mode); the test set was written by Claude.
- **Voice:** transcription accuracy on project names, the invented-details risk, and Gemini's free-tier data terms (spike 10 skipped).
- **Usage calibration:** is "tokens per 1%" stable per model? Needs passive logging over days (spike 03).
- **Long-running work:** what happens to a running session when Claude Code auto-updates (spike 00); two processes resuming the same session (spike 01).
- **Scale:** how many parallel agents before rate limits or slowdowns (spike 04).
- **Remote Control:** Claude Code's built-in phone control of local sessions overlaps with DevOS's phone app; what to reuse vs build (spike 09).
- **Phone details:** push notifications for a locked phone (spike 08); Claude's readability on a 47-column phone alone (spike 09).
- **Compaction at 100k+ tokens:** does the handoff rule still hold (spike 11)?

## Top 5 design consequences for the real build
1. **The companion is a LaunchAgent that drives the installed `claude` through the Agent SDK**, one streaming session per agent in its own worktree, with its own session records. Network drops become "paused, offline" and resume with "continue" (ADRs 0001, 0003, 0005, 0006, 0009).
2. **The phone is the control surface, over Tailscale, and the app owns reliability**: a durable approval queue, heartbeats, its own reconnect, and replay from event ids. A sleeping Mac or a locked phone is a normal state, not an error (ADRs 0002, 0010, 0011).
3. **Being away takes preparation, and DevOS does it in a "before you leave" check**: pre-approve from the user-wide permission memory behind a guard hook, keep the Mac awake (away mode, on power), and surface what only works at the Mac (restart password, Docker, protected folders) (ADRs 0006, 0007, 0008).
4. **Usage numbers are coarse and sometimes stale**: show the 5-hour and weekly % from the freshest source with its age, track per-task tokens from `modelUsage`, and label every projection as an estimate (ADR 0004).
5. **Placeless input gets a cheap Haiku suggestion step, and sessions are kept small by topic**: new topic → new session, finished task → handoff summary into a fresh session, compaction only mid-task. Voice joins the same path after transcription (ADRs 0012, 0013).
