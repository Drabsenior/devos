# ADR 0015: Builds run Claude Code the way the Mac does: the developer's settings, model and effort, and auto mode for "Don't ask"

## Status
Proposed (2026-12-18). Changes ADR 0002 decision 7 (settings now always load) and ADR 0008 (the guard narrows when "Don't ask" is on).

## Context
The mobile parity investigation (`docs/investigations/2026-12-18-mobile-parity.md`) found that a build started from the phone was not the same Claude as the developer's sessions on the Mac:
- **Another model.** Builds ran on Haiku (`MODEL = DEVOS_MODEL ?? 'haiku'`) and chats on Sonnet. The Mac runs the model and effort set in `~/.claude/settings.json` (at the time Opus 5.5, xhigh effort).
- **No settings.** Builds passed `settingSources: []`, the SDK's isolation mode. That meant no personal or project CLAUDE.md, permission rules or hooks. ADR 0002 had decided to load them; the code didn't.
- **No system prompt** for builds in sandbox projects, and DevOS's own rule texts told builds to stop and ask ("that asks the developer", "skip it and say so"). Recent results ended in questions the Mac doesn't ask.
- **DevOS's guard asked where the Mac doesn't.** With "Don't ask" on, every approval still on the phone came from DevOS's own guard: an `rm -rf` of a temp folder, or a script that reads the .env. On the Mac the developer uses Claude Code's auto mode, where a classifier approves or refuses each action.

Checked with Agent SDK 0.3.346 and Claude Code 2.1.352 (facts, from runs on the Mac):
- `settingSources: ['user', 'project', 'local']` loads the personal and project CLAUDE.md. A build quoted both. With no model given, the run uses the settings' model and effort (Opus 5.5, xhigh); `effort: 'low'` overrides that.
- `permissionMode: 'auto'` works through the SDK: an `rm -rf` of a temp folder ran without a call to `canUseTool`.
- The init message doesn't report effort; hooks get `effort.level`.
- Claude Code doesn't load a project's CLAUDE.md for folders under the system temp folder.

## Decision
1. **Builds load the developer's settings** (`settingSources: ['user', 'project', 'local']`), always. The developer chose this on 2026-12-18 ("Load it, exactly like the Mac"), knowing that it includes the personal `~/.claude/CLAUDE.md`.
2. **Builds and chats use the Mac's model and effort** by default, read from `~/.claude/settings.json` (`model`, `modelSettings[<id>].effortLevel`, `effortLevel`). The phone can pick another model (Opus, Sonnet, Haiku) and effort (low to max) for builds and chats, or go back to "Same as Mac". Each build records and shows what it ran with: model, effort, permission mode. Background jobs (sorting the inbox, summaries, the router) keep a small model.
3. **Builds always get Claude Code's own system prompt** (`preset: 'claude_code'`). DevOS only appends its own notes. The rule texts that made builds stop and ask were removed.
4. **"Don't ask" means Claude Code's auto mode** (`permissionMode: 'auto'`): its classifier decides each action, as on the Mac. DevOS's guard hook keeps only what DevOS itself must enforce:
   - push, deploy or publish from a real project: always asks (refused in strict contexts);
   - a secret's value is never shown;
   - everything else is left to auto mode: deletions, `.env` reads by scripts, installs.

   With "Don't ask" off, builds run in `default` mode with the old guard, and the phone answers each approval.
5. **Anything auto mode still escalates goes to the phone** through `canUseTool` (ADR 0002's queue), unchanged.

## Alternatives considered
- **Keep Haiku for builds to save quota:** rejected. Weaker work and more questions is the problem being fixed. The phone can still pick Haiku per build when that's wanted.
- **Bypass permissions entirely (`bypassPermissions`):** rejected. The developer asked for parity with the Mac, not a blanket bypass, and the Mac runs auto mode.
- **Keep DevOS's broader guard under "Don't ask":** rejected. It was the source of every extra approval.
- **Load only project settings:** rejected by the developer.

## Consequences
+ A build from the phone uses the model, instructions, rules, hooks and permission behaviour the developer gets at the Mac.
+ Each build shows which model, effort and mode it used, so a weak result can be traced.
− Builds cost more: Opus at xhigh, not Haiku. This is an estimate, not measured over real use. The phone's picker is the control.
− Auto mode's classifier decides what runs without asking. DevOS no longer adds its own check on deletions or secret-file reads when "Don't ask" is on.
− The personal CLAUDE.md applies to builds too, including reminders meant for interactive sessions.
? Revisit if auto mode's behaviour through the SDK changes, if quota use from phone builds turns out too high, or if a build does something the developer wouldn't have allowed at the Mac.
