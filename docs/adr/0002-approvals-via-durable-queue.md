# ADR 0002: Approvals and questions go through a durable request queue

## Status
Accepted (2026-12-07). The developer settled the last open point, personal settings: load them, after asking.

## Context
Spike 02 (`spikes/02-permission-prompts/FINDINGS.md`) tested catching Claude Code's approval requests and clarifying questions in our own code, handing them out of the process (a file queue standing in for the phone) and answering later. SDK 0.3.337, CLI 2.1.337, model Haiku.

What we know now:
- **Every request can be caught and answered from outside the process.** This held for Read, Write, Edit, Bash and AskUserQuestion. Each request carries stable IDs (`toolUseID`, `requestId`) plus card-ready text: `displayName`, `description`, `decisionReason`, `blockedPath`, and "always allow" `suggestions`. AskUserQuestion comes through the same path with `requiresUserInteraction: true`.
- **No timeout on our side.** The docs say "The callback can stay pending indefinitely", and a 90 s wait and a 10 min wait both completed normally. The session reports `requires_action` the whole time.
- **A plain deny message is not a reliable way to redirect.** It reaches the model as a bare tool error, with no sign it came from the user. Haiku treated "Rename it instead" as suspicious and retried `rm`. Saying it's from the user worked; so did `interrupt: true` followed by a real user message.
- **If the Mac-side process dies, the pending request fails, but quietly.** The orphaned CLI lived about 7 s, recorded "Tool permission stream closed before response received", made **two more model calls on its own** (retry, then a summary), and exited. Nothing ran without approval. On resume, Claude asks again with a **new** `toolUseID`, so the old request can never be answered.
- **Default settings load the developer's personal setup.** With `settingSources` left at its default, a DevOS session read `~/.claude/CLAUDE.md` and followed it. It read the private job-search checklist without asking, because the broad `Read(//Users/********/**)` allow rule covered it. The same rule also auto-approved the read outside the project.
- The developer asked that nothing get lost when the Mac, the phone or a server in between loses network, and that the health of every part be checked.
- **Mode and model can change mid-session** (addendum test, streaming input). `setModel('sonnet')` took effect on the next turn. `setPermissionMode('bypassPermissions')` is **rejected** unless the session was launched with `allowDangerouslySkipPermissions: true` ("Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions"); with the flag, the session still starts in `default` and switches when asked. In bypass mode, Bash no longer reaches `canUseTool`, but **AskUserQuestion still does**.
- The developer's own preference is bypass mode on by default. Their decision for DevOS (2026-12-07): ship with `default`, and make the mode and model configurable.

## Decision
1. **One path for every approval and question.** Every session runs with `permissionMode: 'default'` and a `canUseTool` callback that writes the request to a **durable queue on the Mac** (on disk, surviving a companion restart) before it goes anywhere else. The key is `session_id` + `toolUseID`, and `requestId` is kept. Each request is in one of these states: `pending → answered | denied | expired`.
2. **The phone card shows:** `displayName`, `description`, the full `input` (for Bash, the whole command: one approval can cover a chained `echo … && rm …`), `decisionReason` and `blockedPath`. "Always allow" choices come from `suggestions`, and none is offered when `suppressAlwaysAllowRule` is set. When `defaultToNo` is set, the card opens on Deny. Questions (`requiresUserInteraction`) show their options and send back `updatedInput: {questions, answers}`.
3. **Answers are applied once.** The queue drops a second answer for the same key (a phone or server retry). An answer for an `expired` request is not applied; the phone is told "This request expired. Claude asked again."
4. **"Deny, and do this instead"** is sent as a deny with `interrupt: true`, then the redirect text as a **real user message** into the same session (streaming input). A plain deny message is never used to carry an instruction. A deny without a redirect uses a message that says it came from the user ("The user denied this…").
5. **When the companion crashes or restarts:** mark every `pending` request of that session `expired`, resume the session, and let Claude ask again as a new request. On a normal shutdown the companion stops its `claude` children itself, so orphans don't spend usage.
6. **Network health across Mac, phone and server** is a requirement, not decided here. The queue gives "nothing lost on the Mac side". Delivery and reconnect between phone, server and Mac will be designed after spike 07 (Mac network drops) and spike 08 (phone over Tailscale).
7. **Personal settings: ask, and load them when the person agrees** (the developer's decision, 2026-12-07: "they are important"). On first setup DevOS asks whether to load the person's own Claude Code settings, recommending yes:
   - Yes → `settingSources: ['user', 'project', 'local']`. No → `['project', 'local']`. The choice can be changed later in settings.
   - The question says what this brings in: the personal `~/.claude/CLAUDE.md` instructions, personal allow and deny rules, skills and plugins.
   - The developer's own setup: loaded.
8. **Permission mode and model are configurable.** DevOS defaults to `permissionMode: 'default'`, which the developer chose. The user can change the mode and model as a global default, per project, and per session from the phone, mid-session with `setPermissionMode()` and `setModel()`. To keep bypass available mid-session, every session launches with `allowDangerouslySkipPermissions: true`; it still starts in `default`. In bypass mode the phone gets only questions (AskUserQuestion), no approvals. The card or status shows the current mode so the user always knows.

## Alternatives considered
- **Never load personal settings** (my first recommendation, after the job-search read): rejected by the developer. Personal settings matter, so the person chooses.
- **Keep the callback waiting in memory only, with no queue:** simplest, but a companion crash loses the phone's view of the request, and the phone could answer something that no longer exists.
- **PreToolUse hook returning `defer`** (end the turn, resume later with `--resume`): lets the process exit while waiting. Not tested yet. It may be the better fit for very long waits, but it needs `-p` mode, and resuming has its own cost. Revisit after spike 07.
- **Return `null` from the callback and answer out-of-band with `requestId`** (the SDK supports this): could let a server answer directly. Not tested. If it's done wrong, the tool waits forever ("fail-closed").
- **Plain deny message for redirects:** tested. Haiku treated it as a possible injection and ignored it.

## Consequences
+ Phone approvals are possible with no timeout pressure. The queue makes requests survive a companion crash as clearly expired, not silently lost.
+ The redirect arrives as a real user instruction, so it works even when the model distrusts tool output.
− With the interrupt route, the interrupted turn ends as `result/error_during_execution`, which the companion must treat as normal, and the redirect costs one extra turn.
− After a crash, the user has to approve the same action again (new ID). Matching the old request to the new one by command text is possible later, but not planned.
− Launching every session with `allowDangerouslySkipPermissions: true` means a bug in our mode handling could switch a session into bypass. The mode must only change on an explicit user action, and the change must be logged.
− With personal settings loaded, every DevOS agent follows the personal `~/.claude/CLAUDE.md`. In spike 02 that meant reading the job-search checklist and asking about it in a sandbox task: extra tokens on every phone-started session.
− Broad personal allow rules (such as `Read(//Users/<you>/**)`) let agents read outside the project without a phone approval. Fewer notifications, but less oversight.
? Revisit if `defer` or out-of-band answers prove simpler in spike 07 or 08, or if stronger models (Sonnet, Opus) follow plain deny messages. Only Haiku was tested.
