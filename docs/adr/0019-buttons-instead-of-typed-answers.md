# ADR 0019: Buttons instead of typed answers

## Status
Proposed (2026-12-23). Replaces point 3 of ADR 0018 for chats (the yes in the next message). "A tap sends that answer" (point 3) is replaced by ADR 0020. Extended by ADR 0024 (several questions, requests for information, forgotten buttons).

## Context
Asked by voice on 2026-12-23: a deploy should ask first, but with "a button like deploy … instead of typing out everything", and "not just here, … across the platform".

A chat held a push or deploy until the developer's next message was a yes, and that yes counted only if Claude then ran exactly the same command. Each reply is a new session, so it often didn't: that evening "Yes deploy it" and "Yes deploy the changes u made" both went by and the server deploy still never ran. Those replies also ran on Haiku, because Auto took a short "deploy it" for a quick question.

## Decision
1. **A push, deploy or publish shows a card and waits for a tap,** in chats as in builds and continued sessions: what it does in words, the whole command, and a button named after it (Push, Force push, Deploy, Publish, "Push and deploy"). The same session runs the command after the tap and carries on, so nothing has to be repeated. "Not now" runs nothing.
2. **Claude doesn't ask for the go-ahead in words.** It is told to run the command; the card is the question. A typed yes while a card waits counts as the tap. Any other message ends the wait, runs nothing, and is answered.
3. **A question that can be answered by choosing comes with 2 to 4 buttons** (`offer_options`), in chats and at the end of a build. A tap sends that answer as a message. Nothing waits for it, so it works hours later and after a restart. A build can't be started in the same message as an offered choice.
4. **In Auto, a message that tells Claude to push or deploy uses the model and effort the developer uses at the Mac.** A question about deploying doesn't. This is our reading of "with a model I usual" in the memo, which may have been "a modal as usual".
5. **The guard looks at every part of a command, and a push or deploy counts first.** Before, `danger()` returned its first match only, so with "Don't ask" on `git commit --amend && git push` or `git branch -D x; vercel --prod` ran without asking.

## Alternatives considered
- **Make the typed yes more forgiving:** still typing, and a yes that covers "something like" the held command is a weaker check than a tap on the command itself.
- **One tap for a whole series of pushes and deploys:** rejected; asking before each one is the developer's choice of 2026-12-22. Claude is told to join steps that belong together into one command.
- **AskUserQuestion for closing questions too:** it keeps a session waiting. It stays for questions a build can't go on without.

## Consequences
+ Deploying from a chat is one message and one tap, and the command shown is the command that runs.
− A chat's process stays open while its card waits. If the companion restarts meanwhile, the card goes, nothing runs, and the reply says so.
− Chats answered by Gemini have no tools, so no buttons.
? Whether Claude offers buttons whenever it should depends on its instructions; it isn't enforced. For builds, ADR 0024 adds the ones it forgot.
