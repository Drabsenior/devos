# ADR 0003: Agent adapter: one streaming session per agent, with our own session record

## Status
Accepted (2026-12-13)

## Context
Spike 01 (`spikes/01-claude-code-control/FINDINGS.md`) tested driving Claude Code from Node with SDK 0.3.337 and CLI 2.1.337. Together with spikes 00 and 02, it established:
- Follow-ups, `interrupt()`, `setModel()` and `setPermissionMode()` work only with **streaming input** (an async generator as `prompt`). One `query()` then serves the whole conversation under one `session_id`.
- **Resume** works from a new process, after a crash (spike 02) and after Ctrl+C. Partial answers are saved and the model knows where it stopped. But resume **does not restore the setup**:
  - With a different `cwd`, the session silently runs in that folder (`cwd` and `original_cwd` both change) and loses its `additionalDirectories`.
  - Model, mode and settings sources come from the options passed at resume.
- **`additionalDirectories`** lets the session read another project without approval prompts.
- **Usage fields are mixed.** `result.usage` is per turn and **zero for an interrupted turn**, while `total_cost_usd`, `modelUsage` and `duration_api_ms` are running totals for the session's lifetime, even across processes.
- **An interrupted turn ends as `result/error_during_execution`.** `interrupt()` returns a receipt (`still_queued`).
- **Ctrl+C or SIGTERM ends a Node host immediately** unless it handles the signal itself. The CLI still saves the partial answer.
- The first event arrives in 0.24–0.47 s.

## Decision
1. **One long-lived streaming `query()` per active agent session.** The companion owns the input generator: phone messages, redirects (ADR 0002) and follow-ups are all pushed into it.
2. **The companion keeps a session record** in its own store, created at session start and updated on each change:
   - `session_id`, the original `cwd`, `additionalDirectories`
   - `model`, `permissionMode`, `settingSources` (ADR 0002)
   - the CLI path and version (ADR 0001)
   - status, and the last `modelUsage` totals

   Every resume passes these values back. DevOS never resumes with a different `cwd` unless the user explicitly asks to move the session.
3. **Usage is accounted from `modelUsage` deltas** between consecutive `result` messages (per model), never from the sum of `result.usage`, so interrupted turns are counted. `total_cost_usd` is shown only as an estimate (details in spike 03).
4. **Status mapping:**
   - `error_during_execution` straight after our own `interrupt()` → "stopped".
   - Other `is_error` results → "failed".
   - `requires_action` (ADR 0002) → "waiting for you".
5. **Shutdown:** the companion handles SIGINT and SIGTERM. It interrupts and closes active queries, saves session records and the approval queue, then exits.
6. **Live output:** forward `stream_event` text deltas, batched (exact batching decided in spike 09).

## Alternatives considered
- **A new `query()` per message, resuming each time:** simpler, no long-lived generator. But every message would pay process start-up and re-send the session setup, interrupt and mid-session mode or model switches wouldn't be available, and each resume risks the `cwd` drift above.
- **Rely on Claude Code's own transcript for the session's folder:** the transcript doesn't record the setup we need (additional directories, mode, settings sources) in a supported way, and its format is internal.
- **Sum `result.usage` for usage:** undercounts interrupted turns (seen as zero).

## Consequences
+ One place (the session record) answers "where is this agent, with what model and mode", which is what the phone shows.
+ Resume after a crash, a restart or Ctrl+C puts the agent back exactly as it was.
− The companion must keep a process and generator alive for each active session, and clean them up properly (orphans spend usage, spike 02).
− Our session store duplicates some of what Claude Code keeps, and must be kept in sync if a session is also used from the terminal.
? Open: two processes resuming the same session at once (Mac and phone). Untested; decide before building "continue on phone".
