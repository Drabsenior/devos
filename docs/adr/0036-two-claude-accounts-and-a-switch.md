# ADR 0036: Two Claude accounts signed in, and a switch between them

## Status
Proposed (2026-12-29).

## Context
Asked on 2026-12-17: "is it possible to be logged in to two accounts at the same time and switch between both without needing authorization", and again on 2026-12-29, after switching by hand with `/login`. Claude Code's docs describe it: a configuration folder per account (`CLAUDE_CONFIG_DIR`), each with its own Keychain entry. An automatic change of account when a limit is reached was asked for too, and declined: that would be a way around the plan's limits.

## Decision
1. **Two folders:** the Mac's own (`~/.claude`, variable unset) and `~/.claude-account2`. The developer signs in to the second once, in Terminal; DevOS never sees a login.
2. **The developer switches,** on the Claude usage page, which shows both accounts and what each has used. DevOS never switches by itself and doesn't suggest it at a limit.
3. **Only DevOS switches:** builds, chats and its small background jobs. The Mac's terminal and editors, and DevOS's own terminal, keep the Mac's account.
4. **What is running finishes on its account.** A build continued later runs on the account in use then, in a copy of its conversation (`forkSession`), because the API can refuse to continue a session begun under another sign-in. Work stopped by a limit goes on when the account in use has room, so also after a switch.
5. **One set of sessions and settings:** in the second folder, `projects/` (sessions and memory), `settings.json`, `CLAUDE.md`, agents, commands and the developer's own skills are links to `~/.claude`. Trusted folders and MCP servers are copied. Not shared: the sign-in, plugins, and what Claude Code syncs from claude.ai.
6. **Usage readings belong to an account.** Both sign-ins are checked every minute (`claude auth status`, no model call), so a `/login` in the terminal no longer shows one account's usage as another's.

## Alternatives considered
- **A one-year token per account** (`claude setup-token`): one folder for everything, but the docs say it can't fetch claude.ai connectors, and don't say whether usage can be read with it.
- **Copying a session's file at each switch:** what was done by hand; two copies then drift apart, and DevOS would have to read two places.

## Consequences
+ Switching takes one tap and no browser.
− Links depend on how Claude Code lays out its folder. If it replaces one with a real file, DevOS keeps that file aside under another name and links again.
− `/login` in the terminal still changes the Mac's own account, for DevOS too while that one is in use.
