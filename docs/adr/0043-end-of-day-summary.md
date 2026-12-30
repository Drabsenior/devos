# ADR 0043: The end-of-day summary is sorted by code and worded by Claude

## Status
Proposed (2026-12-26). Builds on ADR 0021 (one set of records) and the morning brief (`threads.ts`).

## Context
Asked by voice on 2026-12-26: "end of day notes, a summary of things and features I implemented and what I have started and not done … because my mind got already, I don't know what task I did, what I didn't do." Asked beforehand, the developer chose: at 9 pm with a notification; only what DevOS has recorded; under "started but not finished" only that day's; read and corrected in a chat, like the morning brief.

The summary stands in for their memory, so its two worst mistakes are calling something finished that isn't, and leaving something out. A model asked to "summarize the day" makes both.

## Decision
1. **Code decides what is in it and where** (`dayItems`): each record worked on that day, once, under finished, started or anything else, from the standing `knowledge.ts` works out. A build that isn't merged is "started: waiting for your review". Being put in a list, reminded or pulled in from the CRM isn't work and isn't listed. The Done button counts as finishing. What DevOS closed by itself after finding it in the code (ADR 0027) isn't something they did, unless it was also worked on that day; code that is done with a step left for them by hand isn't finished; a build moved to another project is told by the build there.
2. **Claude (Sonnet) only words it.** It joins records of the same work and writes the lines, naming the records each covers. A line stands only in a section one of its records belongs to; a finished or started record it left out is added in plain words. The one thing it may judge: work in the developer's own checkout, where DevOS can't tell; it goes under finished when the build's last report says it is complete, marked "(not confirmed)".
3. **At 9 pm** (`DEVOS_SUMMARY_HOUR`). Sessions still being typed in are read first. If Claude can't be reached it is tried every 10 minutes, and from 9:30 the plain list goes out instead. Work after it is written belongs to the next evening's. If the Mac slept through the evening, the summary comes the next morning after the quiet hours. A day with nothing recorded sends nothing. The push holds counts only.
4. **It is a chat Claude starts.** A correction rewrites the summary itself (`fix_summary`), so it is right when read back later, and marks the record (thread, note, reminder, activity; the client's system isn't touched). What they say they did away from DevOS is added when they say it, never guessed or asked for.
5. The phone shows it on Home from the moment it is written, always on Threads (with "Write now"), and keeps every earlier day.

## Alternatives considered
- **Part of the morning brief:** it already says what was finished, but the next morning, at most 5 lines, and beside what to do next.
- **All open work under "started":** the Threads page has that; the developer chose only that day's.
- **Reading git commits of every project:** more complete, but not what was agreed ("only what's recorded"), and most commits come from sessions and builds that are recorded.

## Consequences
+ Nothing recorded as finished or started can go missing, whatever the model writes.
− About $0.02 a day (API prices), plus the readings of that day's sessions, which would have come later anyway.
− A thread records when it was last worked on, not every day it was: one worked on again before a late summary is written shows only in the next one.
