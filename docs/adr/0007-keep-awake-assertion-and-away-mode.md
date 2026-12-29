# ADR 0007: The companion holds a "prevent system sleep" assertion while agents run, with an optional away mode

## Status
Accepted (2026-12-11). A batch of notes can shut the Mac down when it has ended: ADR 0023, decision 12.

## Context
Spike 06 (`spikes/06-power-sleep-wake/FINDINGS.md`) measured sleep and wake on macOS 26.6.2 (Apple Silicon MacBook, AC power) with a 15 s heartbeat LaunchAgent and the power log.
- **Headless `claude -p` doesn't keep the Mac awake**, while interactive Claude Code holds `caffeinate -i -t 300` as it works. DevOS agents run headless, so nothing keeps the Mac awake unless the companion does.
- **`caffeinate -i -w <pid>`** kept the Mac awake through a job with the display off; it slept 5 s after.
- **Lid closed on power:** with `-i` the Mac slept in 19 s ('Clamshell Sleep'). **With `-s` (PreventSystemSleep) it stayed in a "DarkWake state":** display off, while processes, Wi-Fi and ping replies kept going. It slept the moment the assertion was released. `-s` is valid only on AC power.
- **Asleep, a job freezes rather than fails.** A 200 s `sleep` took 20.5 min of clock time, advancing only during macOS's own DarkWakes.
- **Idle sleep waits for the display to sleep** (60 min here), whatever the `sleep` setting says.
- **A scheduled wake** (`sudo pmset schedule wake`) is a full wake with the lock screen up. Background work starts at once behind the lock screen. Scheduling needs root.

## Decision
1. **While any agent runs, the companion holds a PreventSystemSleep assertion** tied to that work, and releases it when the last agent finishes so the Mac can sleep normally. The real build uses `IOPMAssertionCreateWithName` (`kIOPMAssertionTypePreventSystemSleep`) from the companion; `caffeinate -s -w <pid>` is the fallback. The assertion is named after DevOS, so it's clear in `pmset -g assertions`.
2. **On battery** the companion also holds PreventUserIdleSystemSleep, since `-s` does nothing there. The phone shows "On battery: closing the lid pauses work".
3. **Away mode** is a choice in the "before you leave" check (ADR 0006 decision 8). When the user turns it on, the companion holds the assertion for the whole time away, not just while agents run, so new tasks from the phone start at once, even with the lid closed. It works on AC only. It ends when the user comes back (first unlock) or turns it off from the phone.
4. **The "before you leave" check adds:** the charger plugged in (required for lid-closed work and away mode), the battery level, the away-mode choice, and the warning "Lid closed still means running: don't put the Mac in a bag".
5. **The companion tracks sleep and wake** (IOKit sleep and wake notifications) and keeps a record of when the Mac was asleep:
   - Time asleep is never counted toward an agent's "stuck" timeout (spike 07).
   - After a wake, the companion checks its network and connections before marking anything failed.
   - The phone shows "Mac was asleep HH:MM to HH:MM".
6. **The companion doesn't schedule wakes** (it needs root, ADR 0006). Users who want them can set a repeating wake once at the Mac (`sudo pmset repeat wakeorpoweron …`), described in the setup checklist. Away mode is the recommended path.

## Alternatives considered
- **`-i` only (PreventUserIdleSystemSleep):** enough with the lid open, but closing the lid stops everything. Rejected as the only mode, but kept for battery.
- **Turning sleep off in settings** (`sudo pmset -c sleep 0` or "Prevent automatic sleeping on power adapter"): changes a system setting for all time, needs `sudo`, and DevOS would hold the Mac awake even with nothing to do. Rejected.
- **Asking for an external display, keyboard and mouse (clamshell mode):** a hardware requirement, not needed now that `-s` was shown to work.
- **Scheduled wakes from the companion:** need root, and a full wake turns the screen on. Rejected for v1.

## Consequences
+ Agents keep working with the lid closed on power, and the Mac still sleeps when there's nothing to do.
+ Away mode keeps the Mac reachable from the phone for new tasks.
− Away mode uses power and makes heat with the lid closed for hours; the long-run effect isn't measured.
− On battery, a closed lid still stops work.
? Revisit if spike 08 shows a sleeping Mac can be woken by a connection over Tailscale (then away mode might not be needed), or if running for hours with the lid closed turns out too hot.
