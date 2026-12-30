# ADR 0038: A clash is fixed in a new session, and a run counts only its own use

## Status
Accepted (2026-12-30, asked by the developer after an investigation of their usage).

## Context
- "Have Claude fix the clash" resumed the build's old conversation. Its cache had expired, so all of it was loaded again: 200k tokens on average, about two thirds of what a fix cost. On 2026-12-30, 18 fixes started together took the 5-hour limit from 64% to 100% in 96 seconds, and 17 of them failed on it.
- Claude Code (seen with 2.1.358) goes on counting when a session is resumed or forked: a result's `total_cost_usd` and `modelUsage` are the session's, not the run's. DevOS added them up per run, so builds with follow-ups were counted several times: $1,671 in a week whose logs came to $460.

## Decision
1. **A fix is a new session** in the build's own copy, on its branch. It is told the job, what the developer asked for and added, and the last report of the work itself. The phone sends `fresh: true` with the message; an app from before this still resumes.
2. **The build goes on in that session.** Later messages to it resume the fix's session, not the long one before it.
3. **A run's use is its result less the count the session had before it,** read from the last `cost-state` line in the session's log. A total below that count is a run that reported only itself, and is taken as it is.
4. **Builds already counted are put right once,** at the next start, from the same lines; for one continued from the Mac, less what it had used there. The old figures stay in `tasks.counted_before`.

## Consequences
+ A fix should cost about a third of what it did (estimated from 24 fixes).
- The new session doesn't know the old conversation's details, only the handover above and the code.
- Many fixes at once still add up: they aren't spaced out.
- `cost-state` isn't documented. Without it, a resumed run would be counted too high again: `scripts/fresh-fix-test.ts` uses a stand-in, so compare a build's cost with its log after a Claude Code upgrade.

Test: `cd companion && npx tsx scripts/fresh-fix-test.ts <scratch dir>` (no Claude calls).
