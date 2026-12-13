# ADR 0012: A Haiku router suggests where new prompts go; finished tasks hand off to fresh sessions

## Status
Accepted (2026-12-13)

## Context
Spike 11 (`spikes/11-prompt-router/FINDINGS.md`, Claude Code 2.1.346, Agent SDK 0.3.337) tested a routing step for prompts that arrive from the phone or the thought inbox. It decides between continuing the current session, a new session in the same folder, another known project, or a new folder. The test used six stand-in projects with one-line descriptions and 20 labelled prompts.
- **Haiku with JSON output was right 20/20, twice, with identical decisions.** About 1.8k input tokens and ~$0.0005 per prompt (SDK estimate at API prices); a median 3.0 s per call (2.6–4.6 s), almost all of it the API call. It handled the hard cases: a prompt naming two projects (new session, confidence 0.6), "rename photos" (a new folder, not the car marketplace), and a general question (stay).
- **Asking for JSON in plain text was worse**: 17/20, and one answer contradicted its own reason.
- **Keyword rules got 13/20**, tripped by ordinary words ("commit with a good **message**" → the car marketplace).
- **Context:** on a 23k-token session, `/compact` took 9.7 s and left 19.5k tokens; a handoff summary plus a fresh session took 4.4 s and left 17.6k. Both answered a recall question correctly. About 17.5k tokens is fixed overhead that neither method removes.
- Caveat: Claude wrote the test prompts and descriptions, and the labels were not corrected; real prompts will be harder.

## Decision
1. **Only placeless prompts are routed**: new prompts from the phone or the thought inbox. A prompt typed inside an open session goes to that session.
2. **The router is one Haiku call through the Agent SDK**: a short custom `systemPrompt`, `tools: []`, `settingSources: []`, `persistSession: false`, and `outputFormat` JSON schema (`decision`, `folder`, `confidence`, `reason`). Its input is the current session's folder, title and last few messages, the known projects with one-line descriptions, and the prompt.
3. **The router suggests; it never moves work silently.** The phone shows the suggestion and its reason ("New topic: open in pay-admin?"). Acting without asking is an opt-in setting, and only above a confidence threshold (starting at 0.7). Below it, DevOS always asks.
4. **Each known project keeps a one-line description**, taken from its README or package.json and editable by the developer. The router is only as good as these.
5. **Context upkeep:**
   - A new topic or project starts a new session; nothing is compacted.
   - When a task ends and the next prompt continues the same work, DevOS asks the session for a short handoff summary and starts a fresh session with it.
   - Mid-task, Claude Code's auto-compact is the backstop. DevOS may send `/compact <focus on the current task>` above a threshold (starting at 50% of the window); the threshold is to be tuned on real, larger sessions.
6. **Router decisions and the developer's choice are logged**, so accuracy can be measured on real prompts ("shadow mode") before auto-routing is offered.

## Alternatives considered
- **Keyword rules only**: instant and free, but 13/20; ordinary words send prompts to the wrong project. Usable only to pre-fill a guess while Haiku answers.
- **JSON asked for in the prompt instead of `outputFormat`**: ~500 fewer input tokens, but 17/20 and a self-contradicting answer.
- **A local model**: no network or usage cost, but needs an install and wasn't tested; Haiku is cheap enough.
- **No router; the developer always picks the folder**: simplest, but phone and inbox prompts are exactly where picking is most annoying.
- **Always `/compact` instead of fresh sessions**: slower (9.7 s vs 4.4 s here) and leaves more context; it keeps continuity mid-task, which is where it stays.

## Consequences
+ Phone and inbox prompts land in the right place with one tap, for a fraction of a cent (estimate) and a few seconds.
+ Sessions stay small: new topics never pile onto old ones, and finished tasks don't drag their history along.
− About 3 s before the suggestion appears.
− Every routed prompt costs a small Haiku call against the subscription.
− Handoff summaries can drop details a later prompt needs; the old session stays resumable for that.
? Revisit if: accuracy on real prompts (shadow-mode log) is clearly below the test set's; auto-routing gets asked for; or larger sessions show a different compaction trade-off.
