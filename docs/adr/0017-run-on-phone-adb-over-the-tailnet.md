# ADR 0017: Run on phone: flutter run over adb, linked through DevOS's own Tailscale machine

## Status
Proposed (2026-12-19)

## Context
The developer builds Flutter apps with wireless debugging at home and asked for the same loop away from the Mac: install, hot reload, logs, and debugging if possible. Preview (ADR 0016) only covers web frontends. Spike 12 (`devos-spikes/spikes/12-flutter-remote-run/FINDINGS.md`) found the following:

- The phone's wireless-debugging service listens on all its networks, its Tailscale address included.
- A link from the companion's tsnet machine (ADR 0014) lets the Mac's adb reach it there with the existing pairing.
- `flutter run` works through the link: logs arrive in about 0.3 s, hot reload takes about 1 s with state kept, and the link is as fast as the home network.
- When the link drops, `flutter run` ends but the app keeps running; `flutter attach` resumes hot reload in about 5 s without a reinstall.

The developer only needs this on Wi-Fi.

## Decision
1. **The tsnet helper opens links out**, on the companion's command (stdin JSON: `dial` / `undial`). Each link listens on a stable port on `127.0.0.1` and dials only Tailscale addresses.
2. **The companion links the Mac's adb to the phone** at the phone's Tailscale address and wireless-debugging port, both sent by the DevOS app. The DevOS app finds the port itself with NsdManager (`_adb-tls-connect._tcp` at its own address). When nothing answers, it says to turn on Wireless debugging and offers Developer options. adb's own pairing decides access; there's no new pairing and nothing new is exposed on the phone.
3. **"Run on phone"** runs `flutter run --machine -d <link serial>` in the project's folder or a task's copy. The phone shows the live log (plain `I/flutter` lines and `app.log` events) with Hot reload, Hot restart and Stop, also as notification actions. Claude can read the same log.
4. **Self-healing:** when the link or adb drops, the companion re-links and runs `flutter attach --machine`. It reinstalls only when native code or dependencies change.
5. **Not included:** breakpoint stepping (needs an IDE), mobile data (wireless debugging needs Wi-Fi), iPhone.
6. **Which apps:** linked projects, plus Flutter apps found directly in the home folder and `~/Code` that no project links. Desktop, Documents, Downloads, Library and hidden folders are never looked into. The phone can only start a folder from that list; DevOS's own phone app is refused (flutter run would uninstall it to install a debug build).
7. **Survives a companion restart:** the run is saved while active (`data/phone-run.json`). On startup the companion re-links and attaches.

## Built (2026-12-19)
`companion/src/phonerun.ts`, `/api/phone-run*`, the helper's `dial` command; `phone/lib/phone_run_screen.dart`, `RunOnPhone.kt` (NsdManager lookup, notification and its receiver). Checked on the Galaxy A16:
- **Linking:** the phone found its own port. Android's mDNS cache also held a stale one, so DevOS keeps the port that answers on the phone.
- **First run:** running after 58–61 s (build, then install of the debug app).
- **Reload on save:** a saved edit on the Mac was on screen 3.5 s later (the reload itself 0.8 s).
- **Notification buttons:** Hot restart (7.6 s) and Stop work with the app in front.
- **Dropped connection:** running again 5 s later, attached with no reinstall.
- **Companion restart:** re-attached after 13 s.
- **Log:** the app's lines and errors only, not Android's system lines.

## Alternatives considered
- **The Mac's Tailscale app plus plain `adb connect`:** works, but brings back the app ADR 0014 removed.
- **`adb tcpip 5555` (fixed port, any network):** would solve the changing port and mobile data, but leaves an unauthenticated-until-prompted port open on every network the phone joins. Not needed on Wi-Fi.
- **DevOS builds an APK and the phone installs it:** works without adb, but has no hot reload and no logs.
- **Flutter web through Preview:** only for apps whose plugins support web.

## Consequences
- The link also installs apps to keep, DevOS's own included (ADR 0029, 2026-12-31).
- A full reinstall costs the same as at home (48–88 s for an 88.8 MB debug APK in the spike). Hot reload and `flutter attach` avoid it.
- Only one phone link at a time, and one run.
- "Send to Claude" (a task's run sends its log as a follow-up) was not exercised on the device, to save usage; it calls the same follow-up as the task page.
- Not yet tested with the phone on a different Wi-Fi from the Mac; the first away run is the real test.
