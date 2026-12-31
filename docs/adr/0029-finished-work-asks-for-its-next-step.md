# ADR 0029: Finished work asks for its next step, and DevOS installs itself

## Status
Proposed (2026-12-29). Changed 2026-12-31: the Mac installs the phone's app itself (point 9).

## Context
Said by voice on 2026-12-28, about building DevOS with DevOS: a task had finished a while ago, "but I haven't seen the UI updated … some kind of action need be performed, but wasn't performed, I need to be aware of it and asked to next step to update the UI by installing it or whatever." A finished build sent one notification and then waited silently. Nothing knew that the installed apps were older than the code.

Asked beforehand, the developer chose: one button "Keep and install"; it updates the phone app and the Mac app; builds of every project are listed, and only DevOS is installed; attention through a list in the app, a repeated reminder and a macOS notification.

## Decision
1. **One list, "Waiting for you"** (`waiting.ts`, `phone/lib/waiting.dart`): finished builds of any project whose changes aren't merged, and DevOS's own apps when a newer one can be installed. A line at the top of the desktop's workspace and under Home's "Needs you" names the step and has its button. Builds of a running batch wait until it ends. A build that clashes offers "Have Claude fix it" instead of Keep.
2. **A version is a fingerprint of the source files on disk**, compiled into the app (`DEVOS_BUILD`) and told to the Mac when the app connects. Work done in the developer's own folder counts before it's committed, and committing it later changes nothing. Tests, docs, and files a build writes itself don't count.
3. **It isn't offered while the code is still changing:** a task or a Claude Code session working in the folder, or a file changed in the last 5 minutes. A merge from DevOS is offered at once.
4. **The Mac app is built in place** (`phone/build/…/DevOS.app`, where the developer opens it from), after setting the old one aside; a failed build puts it back. It never quits by itself: "Restart DevOS" does that, and the companion opens the new one.
5. **The phone app can update itself**, when the Mac can't do it (point 9): it fetches the app from the Mac over the connection it already has, goes on where it stopped after a drop, checks the checksum, and hands it to Android's installer, which asks. Built for the phone's own processor only (40 MB instead of 132), and without the pairing token: the app is paired already, and Play Protect may offer to send it to Google.
6. **Reminders:** an hour after a build finished, 4 hours later, then daily, weekly after a week, in one notification for everything, outside quiet hours. "Tomorrow" puts one off until 9:00.
7. **macOS notifications** come from the open Mac app, only while another app is in front. The Dock icon shows how many steps wait.
8. **The companion isn't restarted.** The developer left it out, and a restart ends running builds. The list says when its code has changed, and how to restart it.
9. **The Mac puts the phone's app on the phone by itself, over wireless debugging** (`phoneput.ts`; asked 2026-12-31: "I thought you're gonna install it … instead of just sending the app straight and manually installing it"). Asked beforehand: by itself as soon as it's built; the download when it can't; all their Flutter apps, not only DevOS.
   - It uses Run on phone's link (ADR 0017). The phone says where its wireless debugging is when it connects, at most every 10 minutes, and whenever a new app waits for it; one that waits then goes over by itself.
   - The file goes over first and goes on where it stopped after a drop, then its checksum is compared; the install itself takes about a second. When the link drops during it, the app that is on the phone tells how it ended.
   - Always `pm install -r`: over the old one, its data kept. Nothing is uninstalled or cleared. An app signed differently is left as it is, and that is said.
   - It closes the app. So it waits, up to 10 minutes, while the app runs a foreground service (DevOS does while it records a memo) or its keyboard is up, and opens it again when it was on screen.
   - Not within 10 minutes of the phone starting to fetch that version itself: Android may be asking about it.
10. **Other Flutter apps** (`phoneapps.ts`): "Install" beside "Run" on the Run on phone page, and "Keep and install" on a finished build. A release build, from the project's folder. It starts with a tap: building a client's app after every merge wasn't asked for. When the folder is on another branch than the one merged into, nothing is installed, and that is said.

## Alternatives considered
- **`adb install`:** what was rejected here first (2026-12-29), because installs of 132 MB dropped partway over a relay twice on 2026-12-28. It starts over after a drop; sending the file first doesn't, and it's 42 MB now.
- **Comparing commits:** misses the work in the developer's own folder, which is where most DevOS changes were at the time.
- **`flutter_local_notifications`:** 40 lines of Swift do what is needed. The plugin would also have to be set up in the Android build, which doesn't use it.
- **Restarting the Mac app by itself:** could cut off a recording.

## Consequences
+ One tap from "finished" to "installed"; what didn't happen stays in sight.
− The first version with this has to be installed by hand: older apps can't fetch their own update.
− By itself only while Wireless debugging is on and the phone is on Wi-Fi: Android turns it off when the phone restarts, and may when it changes networks.
− DevOS on the phone closes for a moment while you may be reading in it.
− When you fetch it yourself: Android asks once to allow DevOS to install apps, and to confirm each update. Play Protect may add "App scan recommended" (seen on an Android 14 emulator): "More details", then "Install without scanning", keeps the app off Google's servers.
− An app built by hand without `DEVOS_BUILD` shows as "can't tell which version", with a button to say it's up to date.
− With the Mac app closed there is no macOS notification; the phone's still comes.
− Any change in `phone/lib` counts for both apps, also when only one shows it.
− The apps are built from the developer's folder as it is, uncommitted work included.
