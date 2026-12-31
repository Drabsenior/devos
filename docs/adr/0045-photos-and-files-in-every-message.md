# ADR 0045: Photos, videos and files in every message

## Status
Accepted (2026-12-30).

## Context
"There's currently no upload media option for files, images, or anything like that … I want this everywhere, not only on the
build page." Asked beforehand: every writing box; photos and screenshots, any file, and video (saved for Claude, though it
can't watch it). The camera was offered and not picked.

There are some twenty boxes, each sending to its own address, and what they send is kept on the phone until the Mac answers
(ADR 0024), stored as text, and handed to Claude as text.

## Decision
1. **A file is a line of its own under the words**, `📎 <id>/<name>`. Whatever keeps, sends, queues or stores words takes
   their files along; no address, table or queue needed a field for them.
2. **The file goes first, in pieces of 1 MB** (`POST /api/files/<id>/<name>?at=&size=`). After a drop the Mac says how much it
   has and the rest follows. The words go only once their files are there, so Claude never gets one without the other.
   Up to 2 GB each.
3. **On the Mac the line becomes the file's path** (`companion/src/files.ts`, in the one place that reads a request's
   body), in `data/files/<id>/`. Claude opens it with Read, without asking. HEIC, TIFF and BMP become JPEG, which Read shows. Of
   a video, up to 12 stills are taken and named on its line: that is what Claude sees of it, without the sound.
4. **On the phone a box holds words and files apart** (`FileText`, `DraftText`: `.text` the words, `.all` both), so the line itself
   is never seen or edited. Pictures show as pictures, in the box and in what you sent; anything else by its name. A new
   box: `WithFiles` around it, `AttachButton` in it, send `.all`.
5. **The router and the speech corrections see the words and the files' names only.** Gemini isn't used for a message with
   files: it can't open them.
6. A file you picked is copied into the app, and removed once the Mac has it, or a day after nothing names it any more.

## Consequences
+ Files work offline, in a queue, in a note built weeks later, and in every place that takes words.
− Files stay on the Mac until deleted by hand (`companion/data/files`); nothing removes them yet.
− An older companion can't take them: the message then waits on the phone and says so.
− With files attached the microphone writes into the box instead of sending a voice note, which has no place for them.
