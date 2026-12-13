# DevOS build plan (v1)

Decisions come from the spike phase: `docs/adr/` (all 13 accepted 2026-12-13) and `docs/SPIKES_SUMMARY.md`. Raw findings stay in `~/Code/devos-spikes`.

**Stack:** companion in TypeScript/Node (`companion/`), phone app in Flutter (`phone/`, Android first, iPhone too). During development, agents only work in `~/devos-spike-sandbox/`.

## Milestone 1: the first slice, end to end
> From the phone: start a task in a sandbox project → watch its output live → approve one permission request → see it finish.

**Companion**
- Runs one agent through the Agent SDK, driving the installed `claude` (ADR 0001), as one streaming session with our own session record (ADR 0003), in its own git worktree and branch (ADR 0005).
- Permission requests go into a durable approval queue and wait for an answer from the phone (ADR 0002).
- HTTP + WebSocket server bound only to the Mac's Tailscale address (retry until the interface has it), with a random token on every request (ADR 0010).
- Every event has an id and is kept, so the phone can catch up from its last id; heartbeat every 5 s; dead clients dropped.
- Storage for the queue, session records and events: to decide at the start (SQLite is the likely choice).

**Phone (Flutter)**
- Pairing: enter or scan the Mac's address and token once.
- Screens: task list, "new task" (project + prompt), live output, approval card (allow / deny, with the reason).
- Reconnects by itself on app foreground and when heartbeats stop; shows "Mac not responding since HH:MM" instead of a stale "live".

**Done when:** on the Android phone over mobile data, a task in `~/devos-spike-sandbox/project-a` starts, its output streams live, one permission request is approved from the phone, and the task finishes; locking the phone mid-task and coming back loses no events.

**Status: done 2026-12-13** on a Galaxy A16 (Android 16) over Tailscale, with both devices on the same phone hotspot (reach over the internet was shown in spike 08). Two tasks from the phone: one approved write (`HELLO.md` in its own worktree, main checkout untouched); one 20 s command with the app closed meanwhile, fully caught up on reopening. Claude Code ran `sleep 20 && echo finished` without asking: read-only commands never reach the approval queue.
**Review and merge (done 2026-12-13):** a finished task's leftover changes are committed to its branch; the phone shows the diff and whether it merges cleanly; Merge builds the merge commit with `merge-tree` + `commit-tree` (no checkout touched) and moves the base branch only by fast-forward, which git refuses over uncommitted user changes; Merge and Discard remove the task's worktree and branch. Checked by `companion/scripts/review-test.ts` (15/15) and on the phone. Clean merges don't need ADR 0005's merge worktree; it stays for the conflict case.
**Not built yet:** resolving conflicts (ADR 0005's merge agent), dependency install in new worktrees, and the overlap warning before parallel tasks.

## Milestone 2: working while you're away
**Progress 2026-12-13:**
- Done: keep-awake while tasks work or are paused (`caffeinate -s -i -w`, ADR 0007's fallback); away mode from the phone (AC only; ends when unplugged or at the first unlock after a lock, the latter untested); sleep noticed from gaps in a 5 s tick; offline pause and automatic resume, retries shown as status (ADR 0009); "may be stuck" after 5 min without events, with Stop / Keep waiting (not yet seen for real); Stop, Resume and follow-ups from the phone.
- Checked by `scripts/outage-test.ts` (5/5, outage simulated with a local proxy) and `scripts/phone-test.ts` on the Galaxy A16 (12/12). The phone test found the New task sheet's Start button half under Android's navigation bar (fixed).
- LaunchAgent (2026-12-13): `companion/scripts/install-launchagent.sh` resolves node/claude/git from the login shell into the plist's PATH, refuses protected folders, logs to `~/Library/Logs/DevOS/`, keeps the token out of the log, and checks tools at each start (missing ones shown on the phone). Restarted by launchd ~10 s after a kill; the phone test passed 12/12 against it. Not yet seen: start at login after a restart.
- "Before you leave" (2026-12-13): tasks can be queued; the check shows the Mac's state (power, tools, internet, Docker when a project needs it, automatic macOS updates, what only works at the Mac) and, per task, the rules the permission memory proposes (latest answer wins, any project, edits re-scoped to the task's own copy, reads of other projects and risky rules never proposed, "you said no before" listed). One tap starts them with those rules as `allowedTools`, optionally with Away mode. Every phone answer is remembered (`permission_memory`).
- Guard (ADR 0008): a `PreToolUse` hook makes risky commands ask with a reason shown on the card, whatever the rules say; it matches git's real subcommand (`git commit -m "push it"` is fine, `git -C x push` is not).
- Checked by `scripts/memory-test.ts` (9/9, no Claude calls), `scripts/leave-test.ts` (6/6: a familiar task ran with zero approvals; `--amend` still asked under a pre-approved `git commit *`) and the phone test's leave part (5/5, zero approvals). An edit rule for the task's copy also covers shell redirects into it (`printf … > NOTE.md`).
- Push notifications (2026-12-13): Firebase project `devos-*****`; the companion sends through FCM HTTP v1 with a service-account JWT (no SDK), only "<project>: a task is waiting for your approval / finished / failed / couldn't resume / may be stuck", never commands or code; one notification per task (tag), replaced as it moves on. Verified on the locked Galaxy A16 (read back with `adb shell dumpsys notification`): a test push, then a real task's approval notice replaced by "finished".
- Tapping a notification opens its task, both with the app in the background and after Android killed it (`scripts/push-tap-test.ts`, no Claude calls).
- Milestone 2 is done except: notifications use Android's default channel (no heads-up pop-up; a DevOS channel needs a local-notifications plugin), approving straight from the notification, firebase_messaging 17's new FID `register()` API (we use the deprecated token API, which works), and the optional planning pass (ADR 0008 decision 5).

- Companion as a LaunchAgent at login, with a full PATH and no projects in protected folders (ADR 0006).
- "Before you leave" check: today's queued tasks, what each needs, pre-approval from the user-wide permission memory behind the guard hook (ADR 0008), at-the-Mac warnings (restart password, Docker, updates).
- Keep-awake while agents run, and away mode on power (ADR 0007).
- Network drops: "paused, offline" and automatic resume (ADR 0009).
- Push notifications for approvals when the phone is locked (Firebase Cloud Messaging; to design).

## Milestone 3: inbox, router and voice
- Thought inbox on the phone (typed and voice).
- Haiku router suggests where placeless prompts go; handoff summaries for finished tasks (ADR 0012).
- Voice memos transcribed with the Gemini API, key in the macOS Keychain (ADR 0013).

## Milestone 4: usage view
- 5-hour and weekly % from the freshest source, with its age; per-task tokens from `modelUsage`; every projection labelled as an estimate (ADR 0004).

## Milestone 5: terminal fallback
- Phone terminal with a server-side screen model, one viewer owning the size, and a labelled key bar with Ctrl (ADR 0011).

## Rules that carry over from the spikes
- Network servers bind to the Tailscale address (or 127.0.0.1), never `0.0.0.0`; anything that can run commands needs a token.
- Shells and agents started by the companion get no `CLAUDE*` variables from its own environment.
- After `npm install`, node-pty's `spawn-helper` needs `chmod +x` (milestone 5).
- Usage and cost figures are estimates and are labelled as such.
