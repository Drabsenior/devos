# ADR 0004: Usage data comes from several sources, freshest first

## Status
Accepted (2026-12-13)

## Context
Spike 03 (`spikes/03-usage-data/FINDINGS.md`) compared every way DevOS can learn the subscription usage (5-hour and weekly %) and per-task tokens. SDK 0.3.337, CLI 2.1.337, Team plan.

- **Per-response data** (`rate_limit_event`; the experimental usage API after a turn): current, matching claude.ai, but whole percentages only. `rate_limit_event` comes once per session, not every turn.
- **The experimental SDK usage API before a turn** (`usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`): one decimal place, about 36 windows with reset times, no model call. But it **lagged reality by 30 minutes or more** (26.4% while claude.ai showed 37%), changes shape after the first turn, and is labelled unstable.
- **`/usage` sent as a prompt:** free (no model call) and parseable display text, but just as stale as the pre-turn API.
- **Transcripts:** an internal format. A plain sum overcounts; de-duplicated, they still miss some calls. The `cost-state` line matches the SDK exactly.
- **Statusline:** documented and stable, but it didn't run in an SDK session. Installing it globally was blocked by Claude Code's own safety check.
- **Per-task tokens:** `modelUsage` deltas (ADR 0003).
- **Overage is disabled for this org,** so at 100% the only option is waiting for the reset.

## Decision
1. **One `UsageSource` adapter** inside the companion hides every source, so the unstable API name can change in one place.
2. **Freshest first:**
   - **Live:** `rate_limit_event` and the post-turn API reading from every DevOS session (whole %).
   - **Polling:** while idle, the companion keeps a tiny helper session and reads the pre-turn API every few minutes (decimals, all windows, reset times). If it disagrees with a newer live reading, the live reading wins and the poll is marked "stale".
   - **Fallback:** parse `/usage` text when the API is missing or renamed.
3. **Every reading is stored with its source and time.** The phone shows the % plus "as of HH:MM" and the reset times. Anything older than 15 minutes is greyed out.
4. **Per-task usage = `modelUsage` deltas per model.** Shown as tokens; dollars only as "estimate".
5. **Warnings come early.** Because overage is off, warn at configurable thresholds (default 70% and 90% of the 5-hour window) with the time until reset.
6. **No calibration claims yet.** "Tokens per 1%" is collected passively over days and always labelled as an estimate.
7. **The statusline is optional** and installed only by the user, if they want DevOS to see usage from their own terminal sessions. DevOS never edits `~/.claude/settings.json` by itself.

## Alternatives considered
- **Experimental API only:** richest, but stale at times and unstable. Unsafe as the only source.
- **Statusline only:** documented, but doesn't run in SDK sessions, needs a global settings change, and only sees terminal sessions.
- **Transcripts only:** an internal format, overcounting unless de-duplicated, and missing calls.

## Consequences
+ The phone shows numbers that are current within a few minutes when DevOS is active, with honest timestamps.
+ No model calls are spent on usage checks.
− While DevOS is idle, the only data is the polled API, which can lag. "As of" timestamps make that visible.
− Usage from claude.ai chats and the developer's terminal sessions is only visible as the account total, not per task.
? Revisit when the usage API is stabilized (the name will change), or if `rate_limit_event` becomes per-turn.
