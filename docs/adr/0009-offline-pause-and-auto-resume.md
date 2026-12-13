# ADR 0009: Network outages pause agents; the companion resumes them automatically

## Status
Accepted (2026-12-13)

## Context
Spike 07 (`spikes/07-network-drops/FINDINGS.md`) cut the Mac's only internet (Wi-Fi) while a Haiku agent was mid-task (SDK 0.3.337, CLI 2.1.345).
- **Short outages heal by themselves.** Outages of 30 s and ~65 s: Claude Code retried (`system/api_retry`, backoff from ~0.5 s doubling to a ~33–35 s cap) and finished the task on its own.
- **Longer ones end cleanly.** After about 200 s offline (10 retries) it gave up: `RESULT subtype: "success", is_error: true, terminal_reason: "api_error"`, with the message "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)". The SDK then threw. Offline retries carry `error: "unknown"` and `error_status: null`.
- **Resume completes the task.** Resuming the same session with "continue" once the network was back finished the task without repeating done steps.
- **Silence is longest before the first retry:** up to 65 s with no SDK event (≤ 35 s between later retries). The documented first-byte timeout is 180 s.

## Decision
1. **Outcome is read from `is_error` and `terminal_reason`, never from `subtype`.** A session that ends with `terminal_reason: "api_error"` while the companion's own network check fails, or with a connection error text (ENOTFOUND, "Can't reach the API server"), is marked **paused: offline**, not failed.
2. **Auto-resume.** The companion checks that it can reach `api.anthropic.com` every 15 s while any session is paused for the network. When it can, it resumes each paused session with `continue`, one at a time. If the resume fails the same way, the session goes back to paused. After 3 failed resumes in a row it becomes **needs you**.
3. **Retries are a status, not an alarm.** `api_retry` events update the session to "Retrying (attempt n/10)". Nothing is sent to the phone unless the session ends up paused.
4. **Stuck detection:** a session counts as stuck only when **5 minutes pass with no SDK event** while the Mac is awake (ADR 0007) and online. Any event resets the clock (`tool_progress` heartbeats, `api_retry`, messages). A stuck session is reported to the phone with "interrupt" and "keep waiting" choices; it's never killed automatically.
5. **Phone wording:** "Paused: Mac offline since HH:MM; will resume automatically", then "Resumed at HH:MM". The phone also sees the Mac as offline through the server (spike 08).
6. **Companion ↔ server** (requirement, designed with spike 08): reconnect with backoff, then replay the durable queue (ADR 0002) and the current session statuses.

## Alternatives considered
- **Raise `CLAUDE_CODE_MAX_RETRIES` to 15 and do nothing else:** stretches the window to roughly 6 min (estimate, untested) but still fails on longer outages. Auto-resume covers any length.
- **Treat the error result as a failure and notify:** wrong for a known, recoverable cause, and noisy.
- **Kill on a short silence timeout (e.g. 60 s):** would kill healthy sessions waiting out their first retry (65 s observed) or a slow first byte (180 s documented).

## Consequences
+ Outages of any length cost no work. Tasks continue by themselves when the network returns.
+ The phone tells "offline", "retrying", "stuck" and "failed" apart.
− Resume isn't guaranteed to be idempotent (it rewrote a file here). Worktrees (ADR 0005) and the diff review are the safety net.
− `subtype` being "success" on an API error is surprising behavior to depend on; re-check on CLI updates.
? Revisit if a CLI update changes the give-up time or the result shape, or if `CLAUDE_CODE_RETRY_WATCHDOG` starts covering connection errors.
