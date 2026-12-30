# DevOS: build phase

The real DevOS code. Plan: `docs/BUILD_PLAN.md`. Decisions: `docs/adr/` (follow them; propose a new ADR rather than silently diverging). Spike findings: `docs/SPIKES_SUMMARY.md` and `~/Code/devos-spikes/spikes/*/FINDINGS.md`.

## Layout
- `companion/`: TypeScript/Node, run with `tsx`. Agent SDK driving the installed `claude` (`~/.local/bin/claude`, ADR 0001).
- `phone/`: Flutter app (`dev.devos.devos_phone`).

## Testing
- Companion: `cd companion && npx tsc --noEmit`; merge logic `npx tsx scripts/review-test.ts <scratch dir>` (no Claude calls); network drops `npx tsx scripts/outage-test.ts <scratch dir>` (local proxy, a few Haiku turns; never turns Wi-Fi off).
- Voice: the Gemini key is in the Keychain (service `dev.devos.gemini`, account `devos`); never print it. Test memo: `say -o memo.wav --data-format=LEI16@16000 "…"`, then `POST /api/inbox/voice?ext=wav` with the file as the body.
- Misheard names (`src/heard.ts`: names as spoken, corrections learned): `npx tsx scripts/heard-test.ts <scratch dir>` (no model calls); `GET /api/voice-words` lists what it knows, `POST {"forget": "…"}` removes one.
- Notes: `npx tsx scripts/ideas-test.ts <scratch dir>` (`ROUTER=0` skips its seven Haiku calls).
- Automatic runs: `npx tsx scripts/autorun-test.ts <scratch dir>` (no model calls).
- Batch run for notes (ADR 0023): `npx tsx scripts/batch-test.ts <scratch dir>` (no Claude calls: a stand-in agent; its three parts run side by side, about 30 s; `ONLY=run`, `ONLY=stop` or `ONLY=restart` for one); `--claude` instead prepares and builds one note for real (two short Haiku runs). `GET /api/batch` shows the batch, `?id=` an earlier one.
- Nothing typed or recorded is lost (ADR 0024): the Mac's side `npx tsx scripts/kept-test.ts <scratch dir>` (no Claude calls); the phone's side is `phone/test/kept_test.dart`; end to end in a separate "DevOS test" app on a phone or an emulator, `scripts/kept-phone-test.ts` (its header says how to build that app; `DEVICE=emulator-5554 REBOOT=1` also restarts the emulator). **Never uninstall DevOS from the phone or clear its data**: what the Mac doesn't have yet is only there.
- Moving a build started in the wrong project (`src/movetask.ts`, `POST /api/tasks/<id>/move`): `npx tsx scripts/move-task-test.ts <scratch dir>` (no Claude calls: a stand-in agent); notes and threads: `scripts/move-test.ts`.
- Terminal: `npx tsx scripts/term-test.ts <scratch dir>` (no Claude calls); the page is re-read per request, so page fixes need only reopening it on the phone.
- Git status of projects: `npx tsx scripts/git-test.ts <scratch dir>` (a made-up home folder, no Claude calls; `--claude` adds three short Haiku replies); `GET /api/projects/<name>/git`.
- Usage: `npx tsx scripts/usage-test.ts <scratch dir>` (no Claude calls); `GET /api/usage`, `POST /api/usage/refresh`.
- Inbox and router: `npx tsx scripts/inbox-test.ts <scratch dir>` (six Haiku router calls, no agent runs).
- Full access (chats and builds as at the Mac): `npx tsx scripts/access-test.ts <scratch dir>` (about ten small Haiku turns, 40 s); on the phone, in a separate "DevOS test" app beside the real one, `scripts/access-phone-test.ts` (its header says how to build that app). The assessments' fence: `ONLY=fence npx tsx scripts/code-chat-test.ts <scratch dir>` (no Claude calls).
- Buttons (the push/deploy card in chats and builds, answers to closing questions, ADR 0019): `npx tsx scripts/go-ahead-test.ts <scratch dir>` (small Haiku turns).
<<<<<<< HEAD
- Stop for a chat reply (ADR 0020): `npx tsx scripts/chat-stop-test.ts <scratch dir>` (small Haiku turns); pick-then-Send and Stop on the phone, in the "DevOS test" app: `scripts/choices-stop-phone-test.ts` (three Haiku turns).
=======
- Short replies and quick simple requests (`src/reply.ts`, `src/auto.ts`, ADR 0026): `npx tsx scripts/reply-test.ts <scratch dir>` (no Claude calls: a stand-in agent); `--claude` instead times three questions and two small builds for real (about 30 s).
- Stop for a chat reply (ADR 0020): `npx tsx scripts/chat-stop-test.ts <scratch dir>` (small Haiku turns).
- What every chat and build knows (`src/knowledge.ts`: notes, reminders, activities, builds, threads, and where each stands, ADR 0021): `npx tsx scripts/knowledge-test.ts <scratch dir>` (no Claude calls; `--claude` adds five small Haiku turns).
- Is it already done? (`src/checker.ts` looks in code and git by itself, `src/checks.ts` keeps what it found, ADR 0027): `npx tsx scripts/checks-test.ts <scratch dir>` (a stand-in for the models, no Claude calls, about 10 s; `--claude` instead: four made-up items with one or two Haiku calls and one Sonnet call, under a minute); `GET /api/checks`; `DEVOS_CHECKS=0` turns it off. On the phone: `phone/test/checked_test.dart` (`SHOTS=1` writes pictures to `phone/build/shots`).
>>>>>>> main
- Permission memory and guard: `npx tsx scripts/memory-test.ts <scratch dir>` (no Claude calls); end to end `npx tsx scripts/leave-test.ts <scratch dir>` (two tiny Haiku tasks).
- Phone: `cd phone && flutter analyze && flutter test`.
- Windows of their own in the Mac app (`phone/lib/windows.dart`, `MainFlutterWindow.swift`, ADR 0028): `phone/test/windows_test.dart`; the real windows with `npx tsx scripts/windows-serve.ts <scratch dir>` (made-up running tasks, no Claude calls) and a separate "DevOS test" Mac app (its header says how to build that app). After a Flutter upgrade, check that the "Open in its own window" buttons still show.
- **On the real phone, run the tests yourself** over wireless adb (`companion/scripts/phone-test.ts`, `ONLY=leave`, `ONLY=inbox`, `ONLY=voice`, `ONLY=usage`, `ONLY=terminal`, `ONLY=notes`, `ONLY=autorun`, `ONLY=layout`, `ONLY=active`, `ONLY=ask` or `ONLY=chat` for just that part; `RETURN=<task id>` reopens that task at the end, for when I'm in its chat on the phone; reads the screen with uiautomator, taps with `adb input`, saves screenshots). Look at the screenshots, not just the pass list. Ask me only for physical steps: unlocking the phone, the charger, locking the Mac. If adb lost the phone, ask me to re-pair (Developer options → Wireless debugging → Pair device with pairing code).
- **The companion runs as a LaunchAgent** (`dev.devos.companion`, installed 2026-12-13) on `127.0.0.1:8790`, reached from the phone through its own built-in Tailscale machine `devos` (ADR 0014; `bin/devos-tailnet`, rebuild with `npm run build:tailnet`). After changing companion code: `npm run agent:restart`; log: `npm run agent:log`; remove: `npm run agent:uninstall`. Don't start a second copy on 8790; test scripts use their own ports and data folders.
- Push: the Firebase key is `companion/data/fcm-service-account.json` and the app's config `phone/android/app/google-services.json` (both untracked). Test with `POST /api/push-test` (and `npx tsx scripts/push-tap-test.ts` for tapping one open, phone unlocked), then read the phone's notifications with `adb shell dumpsys notification --noredact | grep -A40 pkg=dev.devos.devos_phone`.
- Install on the phone: `flutter build apk --release --dart-define=DEVOS_PAIR="$(cd ../companion && npm run -s pair)"`, then `adb install -r`.

## Rules
- **Agents started by the companion work in `~/devos-spike-sandbox/`, or in a real project the developer opened to tasks from the phone** (asked 2026-12-16): link its folder, then turn on "Tasks can work here". Each task works in its own git worktree on its own branch; the developer's checkout changes only when they tap Merge; each push or deploy asks on the phone first, and is refused in unattended runs; secrets are used as at the Mac (ADR 0018). A folder linked without that switch runs no tasks. On 2026-12-16 the developer asked for all their projects at once: "Link all" links every git repository in the home folder (one project per repository; worktrees and copies of it are folded in) with the switch on. **Continuing one of their own Claude Code sessions from the phone** runs in that session's own folder (a fork of the conversation; the terminal's session is untouched): edits allowed, risky commands and each push/deploy ask, secrets as at the Mac, nothing committed by DevOS, never run unattended.
- **Claude on the phone has the access Claude Code has at the Mac** (asked twice on 2026-12-23, ADR 0018: "I want access to everything", "give it all access the mac claude have"). Chats with "Full access" and builds open every project, `.env` included, and change and run things; don't add rules or prompts that fence them in. What stays: a push or deploy waits for the developer's tap on its card (never a typed yes, ADR 0019); a secret's value is shown only when asked for; irreversible steps on production data need their go-ahead; another project is changed only when they ask. Only what runs by itself on text other people wrote (the activity assessments, and the checks whether something is already done, ADR 0027) stays read-only and away from secrets.
- **You (Claude Code, building DevOS) still never touch the developer's real projects.** Tests use throwaway repos.
- **Commit or push only when I ask.**
- **Ask before** changing machine settings: `~/.claude/settings.json`, LaunchAgents, `pmset`, `sudo`, global installs. Back up first and note how to undo.
- **Network servers** bind to the Tailscale address or `127.0.0.1`, never `0.0.0.0`; anything that can run commands requires a random token. Stop test servers when done.
- **Keep Claude usage small** in tests (Haiku, short prompts); tell me before anything that runs many or long sessions.
- **Secrets** (Gemini key, tokens) go in the macOS Keychain or untracked env files, never in the repo.
- For Claude Code / Agent SDK behaviour, check https://code.claude.com/docs first; real behaviour wins over docs, and differences get noted.
