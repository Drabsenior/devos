# ADR 0006: The companion is a per-user LaunchAgent; restarts and dialogs are "needs you at the Mac" states

## Status
Accepted (2026-12-11). Decision 8 was added on the developer's request; its per-task part waits on a spike.

## Context
Spike 05 (`spikes/05-macos-permissions/FINDINGS.md`) ran a probe as a LaunchAgent on macOS 26.6.2 (Apple Silicon, FileVault on), with Claude Code 2.1.337 and Docker Desktop 4.46.0.
- **`claude -p` with the subscription login works from a LaunchAgent,** including 8 s after login following a restart, with no keychain prompt.
- **launchd's PATH is `/usr/bin:/bin:/usr/sbin:/sbin`.** `node` (Homebrew keg-only `node@22`), `claude` (`~/.local/bin`) and `docker` (`/usr/local/bin`) aren't found by name. Absolute paths work.
- **`~/Documents`, `~/Desktop` and `~/Downloads` are denied at once, with no dialog,** when the process launchd started is `/bin/bash`. macOS judges every child by that process.
- **After a restart nothing of the user's runs until the FileVault password is typed at the Mac,** and the Mac had no IPv4 address at that screen. That password also logs the user in. After login, Wi-Fi took another 80 s to get an address, and `claude -p` waited for it.
- **Docker Desktop 4.46.0 isn't started at login here, and its first launch after each boot asks for an admin password** to reinstall its privileged helper, which launchd doesn't start at boot. A quit and reopen in the same boot didn't ask. With Docker running, `docker info` by absolute path works from the LaunchAgent.
- **Automatic macOS updates are on,** so the Mac can restart by itself.

## Decision
1. **The companion runs as a per-user launchd agent** in `gui/<uid>` (a plist in `~/Library/LaunchAgents`, or `SMAppService.agent` once it ships as an app), with `RunAtLoad` and `KeepAlive`. It starts at login. It needs no root.
2. **Tool paths are resolved at install** from the user's login shell (`zsh -lic 'command -v node claude git docker'`). They're written into the plist's `EnvironmentVariables.PATH` and the companion config, and checked at each start; missing tools are reported to the phone.
3. **Network is a state, not an error.** At start, the companion waits for a route to the internet before running queued work. First-run timeouts allow for at least 2 min.
4. **"Needs you at the Mac" is a first-class status** on the phone, with the reason: offline (last seen HH:MM, possibly a restart), Docker not running, or a project in a protected folder. After a restart, the companion reports its boot and login times and resumes the durable queue (ADR 0002).
5. **The companion never starts anything that shows a dialog:** no `sudo`, no `osascript … with administrator privileges`, and no launching apps known to prompt (Docker Desktop 4.46 on its first launch after a boot). Docker is checked (`docker info` by absolute path). After a restart, the phone's checklist reads "type your password at the Mac, then open Docker and type it again". Restarting Docker remotely later in the same boot is allowed only once a test shows a LaunchAgent can do it without a prompt.
6. **Projects under `~/Documents`, `~/Desktop`, `~/Downloads` or iCloud Drive are refused when added,** with the reason and a suggestion to move them. v1 asks for no Full Disk Access.
7. **Onboarding shows a one-time checklist at the Mac:** Claude login, tool check, project location, Docker start-at-login, and a warning that automatic macOS updates can take DevOS offline until someone logs in. DevOS changes none of these settings itself.
8. **A "before you leave" check** (the developer's idea, 2026-12-11). Before going out, from a button or a daily reminder, the user sits at the Mac and DevOS shows today's task queue. Each task says what it plans to do and what it will need. Everything that can only be granted at the Mac is done in that sitting, so the work runs on without them:
   - **Machine checks** (from spike 05):
     - Docker Desktop is open if any task needs it (its once-per-boot password).
     - The companion's tools are found and Claude is logged in.
     - The task's project is outside the protected folders.
     - The Mac is on power and set to stay awake (spike 06).
     - A warning appears when a macOS update may install and restart the Mac while the user is away.
   - **Per-task permissions** (measured in spike 06b; the detailed decision is ADR 0008: memory-based list, guard hook, no planning pass by default):
     - **A permission memory** (the developer's idea, 2026-12-11) is the base. DevOS keeps every request asked on the Mac, with the answer, for the whole user across projects, not per project. It's the first part of DevOS's user-wide memory (the developer's "overall brain"), which will hold more later. ADR 0002's queue already sees each request. Remembered file rules are narrowed to the new task's own worktree. Rules approved before are offered again; anything denied before is never pre-approved and is shown as "you said no last time".
     - Each task also gets a read-only planning pass, for what the memory doesn't cover.
     - DevOS turns the memory and the plan into a short list of narrow rules for that task only, for example `Bash(npm test)` or edits inside its own worktree. The user approves the list in one go.
     - At run time, `canUseTool` allows requests that match the task's list without asking and sends everything else to the phone queue (ADR 0002). Whole chained commands are matched (spike 02). Lists never get wildcards that would allow history changes (spike 04), and they expire when the task ends.
     - The SDK doesn't do this for us: in SDK 0.3.337, `ExitPlanModeInput.allowedPrompts` ("Semantic description of the action, e.g. 'run tests'") is marked "Deprecated: no longer used".
   - **What can't be granted ahead is shown as such:** a restart (FileVault), `sudo` or admin passwords, and macOS privacy dialogs.

## Alternatives considered
- **A LaunchDaemon (system domain):** needs root to install, and can't use the user's keychain-held Claude login as simply. With FileVault on, it's very likely no better before the password either (not tested). Rejected for v1.
- **Turning off FileVault or enabling auto-login** so the Mac comes back by itself: it weakens the security of a machine that holds code and credentials. DevOS won't recommend it.
- **Asking for Full Disk Access** so projects can live anywhere: a broad grant, it needs a signed app bundle, and the dialog flow is untested. Revisit with the packaged app.
- **Launching Docker Desktop from the companion after a boot:** on 4.46 it shows a password dialog that nobody can answer remotely. Revisit if the Advanced options, "Allow in the Background" or a newer Docker remove the prompt.

## Consequences
+ No root and no extra login: the companion uses the user's own Claude login, which works from launchd.
+ Failures are explained on the phone instead of hanging on a hidden dialog.
+ The "before you leave" check handles at the Mac what can't be granted remotely, and should cut phone interruptions while away.
− After any restart, including an automatic update, DevOS is offline until someone types the password at the Mac.
− After each restart, Docker tasks wait until someone opens Docker Desktop at the Mac and types the password (with 4.46). Someone has to be there for FileVault anyway.
− Projects in the protected folders can't be used without moving them.
− The planning pass costs usage for every task, and plans will miss some needs; those still go to the phone.
? Spike 06b: the memory covered 86% of requests, the plan 64% with nothing extra (ADR 0008).
? Revisit if FileVault can be unlocked remotely on macOS 26 (for example over SSH), if Docker stops prompting (newer version or settings), or when DevOS ships as a signed app with its own privacy identity.
