# ADR 0020: Limits that keep the Mac up, and tasks that wait for room

## Status
Proposed (2026-12-24).

## Context
Asked by voice on 2026-12-24: the Mac crashed twice, so limit how much of the CPU can be used on the Mac itself, and have DevOS queue tasks beyond what the computer can take.

What the Mac's own records say:
- **2026-12-23 22:30, a kernel panic and restart.** "userspace watchdog timeout: no successful checkins from WindowServer", with the memory compressor at "100% of segments limit (BAD)" and 20 swap files. It ran out of memory, not CPU.
- **2026-12-24 09:02, no restart,** but macOS closed 105 processes for lack of memory.
- Both times about 40 `node` processes held 18 to 28 GB on this 16 GB Mac, 27 of them alike: three runs of nine workers, all started under Cursor. On the 23rd it was one command in a Claude Code session: `npx jest --shard=1/3 & npx jest --shard=2/3 & npx jest --shard=3/3`. What started the ones on the 24th wasn't found.
- A guardrail existed: `~/.claude/hooks/cap-cpu.sh` (September) gives Jest and Vitest 4 workers. It skipped commands with `--shard`, taking that for a limit. Each shard starts a full set, one worker per core minus one. It also edited source code that a command was writing to a file, where the word "jest" appeared.
- DevOS ran at most one or two tasks then and wasn't the cause, but nothing stopped it from starting ten.

macOS has no setting that caps the CPU or memory of a group of programs (no cgroups).

## Decision
1. **The hook limits test workers for the whole Mac, not per run:** 4 in all, shared by the runs in one command and counting those already running; `--shard` is no exception. A number the caller chose stays. Its source is `companion/mac/cap-cpu.sh`.
2. **A memory guard in the companion, for whatever the hook doesn't see** (a terminal, `npm test`, an editor). Every 3 s it reads the kernel's memory pressure and how full the compressor is, the number that reached 100% in the panic. Low on memory: all test workers but two are paused, and continue one at a time when there is room. Almost out (75%): the newest test run is ended, and the phone is told. It touches only Jest, Vitest and flutter test workers of this user. Anything else is named to the developer, never stopped.
3. **Every task start goes through one check for room.** Tasks at once: one per 3 GB beyond 8 GB and one per 3 cores, whichever is less, 1 to 6 (this Mac: 2). The developer can pick another number on the Mac sheet. Low memory holds every start; a busy processor or filling memory holds all but the first.
4. **A task without room waits as `queued`** with the reason, oldest first, and starts by itself, also after a companion restart. That covers new builds, sessions in the developer's folder, continued sessions and follow-ups. "Start now" starts it anyway. Taking back a waiting follow-up leaves its build as it was.
5. A task waiting for the developer's tap doesn't count: it uses next to nothing. Automatic runs start only when nothing waits and there is room.

## Alternatives considered
- **Low priority (`nice`, `taskpolicy`) for agents:** helps a busy CPU, does nothing for memory, which is what crashed.
- **Ending the largest program whatever it is:** could lose unsaved work.
- **A separate LaunchAgent for the guard:** one more thing to install; the companion already runs all the time and is restarted by launchd.
- **`maxWorkers` in each project's Jest config:** about 40 checkouts of one server alone, and none of the next project.

## Consequences
+ The command from the crash starts 3 workers instead of 27.
− Large test suites run slower.
− The guard is off while the companion is stopped. A paused run can pass its caller's time limit.
− Gradle, the Android emulator and browsers are not limited (5 and 4 GB on the 24th).
? The thresholds (45% and 75% full, 10% free) come from two events. The log (`[memguard]`) has the readings to tune them.
