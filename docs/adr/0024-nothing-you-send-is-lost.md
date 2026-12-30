# ADR 0024: What you type or record stays on the phone until the Mac says it has it

## Status
Proposed (2026-12-27). Widens the outbox for recordings (BUILD_PLAN, milestone 11) to everything you type or record. Leaves ADR 0019 as it is: a push or a deploy is still a tap, now.

## Context
Said by voice on 2026-12-27: "On my phone, when the Mac is off or not connected, I write notes by typing and send them. Where do they go? … When I send, [they] disappear." And: "These things should never happen. Both the text or voice should never disappear. Be locally on my phone saved. And when you are sure they … reach the Mac, only then remove. Only then."

Typed text was never saved on the phone. Send greyed the box out behind a spinner for up to 30 seconds; the keyboard went away, the sheet moved, and the next touch landed beside it and closed it. The words were gone, and the error that followed went to a closed page. Recordings had an outbox, but not in every place, and it gave them up on some answers (404, 422); one cut off by closing the app couldn't be played; and the Mac answered "already here" to the whole recording of a memo whose stream had broken, so the phone deleted the only complete copy.

## Decision
1. **Saved first.** Everything you send becomes a small file of its own on the phone, on the disk, before the box is cleared and before any network. If it can't be written, the box keeps its words and says why. This holds for every place that sends your words or a recording: notes, reminders, chats, messages about a note, an activity, a thread or a session, new tasks and follow-ups, answers to Claude's questions, corrections and edits.
2. **Removed only on the Mac's word.** Each item has an id made on the phone (`x-devos-cid`). The Mac answers `received: <that id>` once the item is in its database or, for a recording, on its disk. Nothing else counts: no answer, half an answer, an error, or a "200" from something that isn't DevOS leaves the item on the phone. So does a Mac whose DevOS is older than this (its status doesn't say `receipts`).
3. **Sent again and again, taken once.** On every connect, every 30 seconds while something waits, and on "Send now". The Mac writes a receipt for the id in the same step as the item (`receipts.ts`), so a second arrival gets the first one's answer and does nothing. What goes to one place goes in order.
4. **What the Mac refuses stays too,** with the Mac's reason. It is tried again once an hour and when you ask, and can go as a new note instead (its chat was deleted, no words were heard). Only you delete something the Mac doesn't have, after a question.
5. **You always see where it is.** "Saved on your phone" ("on this Mac" in the Mac app) right after Send, then its words with buttons for what it becomes (Keep as note, Start task, Chat; since 2026-12-29, before that its page), or "Your Mac isn't answering: it goes there by itself when it does". Closed without a pick, it's filed by itself, and a message says where, with Open. What waits shows in the chat or page it belongs to, on Home, and all of it in "Notes on this phone", with its words, Send now, Copy and Delete.
6. **Words not sent are kept as you type,** per box, and are back in it after closing it, leaving the page or the app being closed.
7. **Recordings are written as you talk,** in a form that plays up to where it stops (AAC in ADTS, not .m4a; WAV with its length repaired). One cut off by the app closing is a voice note on the next start. What a full phone has no room for waits in memory and is tried again; if its end never fits, you're told.
8. **Late words don't approve anything.** An item that goes later than half a minute after you sent it, or on a second try, says so (`late`): an old "yes" can't let a push or deploy through that came up since. Allow, Deny and Deploy are never kept to go later. A late edit of a note that has changed on the Mac meanwhile is refused, and your words stay on the phone.
9. **Nothing is cut silently.** The Mac refuses a text over 20,000 characters, and says so, where it used to keep the first 8,000, 4,000 or 2,000.
10. **What you say into a text box is kept until the Mac has the text** (asked 2026-12-29; until then the recording went as soon as its words were in the box). The recording belongs to the box (`Draft.audio`), then to what you send from it (`Kept.heard`), and is removed with that, on the Mac's word. If you erase the words, it stays with the box: "Notes on this phone" offers to send it as a voice note or delete it.

### Gaps closed on 2026-12-29
Besides 10: words you corrected on a recording now go along when it's sent as a new note instead; on a full phone a recording is still sent, and removed after; a damaged entry is shown as it is instead of being skipped silently; your own words for a batch question that is gone move to "Not sent" instead of being dropped; words being typed are put on the disk once you pause; a recording in progress goes to the conversation it was started in when that place shows another one.

## Alternatives considered
- **A database on the phone (sqflite):** one more plugin and a schema to migrate, for a list that is nearly always empty. One file per item can't take the others with it.
- **Taking any 200 as proof:** what the recordings did. A hotel's sign-in page also answers 200.
- **Comparing texts on the Mac to spot duplicates:** two notes with the same words are two notes.
- **Sending in the background while DevOS is closed:** Android runs such work when it likes, and the phone's own Tailscale has to be up. The items are safe meanwhile; left for later.

## Consequences
+ The Mac being off, a lost connection, a killed app or a restarted phone costs time, never words.
+ A new place to type into gets all of this by calling `_keep` in `store.dart`; the Mac needs nothing new for it.
− An item goes only while DevOS is open on the phone.
− The phone and the Mac must both be new. With an older Mac, items wait and say so.
− Not covered: values for a `.env` (never stored on the phone, on purpose), settings and project descriptions, the pairing link, searches and the terminal. The date picked for a reminder isn't kept with its unsent words.
− Uninstalling DevOS or clearing its data on the phone deletes what still waits there. Install new versions over it (`adb install -r`).
