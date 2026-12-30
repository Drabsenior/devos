# 0026: Short replies in plain words, and quick simple requests

## Status
Proposed (2026-12-26).

## Context
A voice note said Claude's replies are "often very long and hard to understand", and that a simple request "is going to take like a forever". Claude Code's code quality is what the developer likes, and it must stay. Asked beforehand, they chose: chats and builds; short, plain words; a lighter model and lighter checks for simple requests.

On the developer's own records, finished builds ended in summaries of about 1,000 to 1,900 characters on average, and chat answers were about as long. Builds in their own copy had no rule about length at all. Every build with Auto on also waited about 5 to 7 s for Haiku to read the job, after its dependencies had been copied (3 to 18 s in the larger projects).

## Decision
- **One rule for every reply** (`src/reply.ts`), given to chats and builds: the answer in the first sentence, usually under 80 words (120 for a finished build), everyday words, and code names only when the developer needs them. What failed, what wasn't checked, what they must do, choices made for them and risks are never left out. The rule covers what they read, not how thoroughly the work is done.
- **Their own answer style comes on top and wins.** "How answers are written" now applies to builds too.
- **Simple requests are marked** (`src/auto.ts`). Haiku says whether a job is simple: small, clear, no cause to find, nothing that could hurt data, money or access. Such a build runs on Haiku or Sonnet, at most at medium effort. It is told to run only the check that covers the change (`LIGHT_RULE`), and to drop that and work properly if the job turns out bigger.
- **The plainest ones skip Haiku's reading** (`quickPick`): one short sentence that changes a text or a color, or opens or restarts something. Anything less plain is read as before. After a failed run, every follow-up is read.
- **Auto picks while the build's copy is prepared**, not after.
- **Chats:** a short factual question goes to Haiku at low effort even when it mentions payments, auth or a migration. Questions that ask for a judgement still go to Opus.

A model the developer picked themselves is never changed. A plainly simple job on it still gets the light checks.

## Consequences
- A job wrongly marked simple gets fewer checks. The build's log says "(a simple request: quick checks)", and a follow-up saying it didn't work goes up a step.
- Large jobs take as long as before, apart from the time saved at the start.
- The morning brief's chat and the read-only assessments keep their own formats.
