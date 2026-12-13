# ADR 0011: The phone terminal is a fallback view; the companion keeps each session as a screen model

## Status
Accepted (2026-12-13)

## Context
Spike 09 (`spikes/09-terminal-streaming/FINDINGS.md`) streamed a shell on the Mac to xterm.js in a browser and on the developer's Android phone over Tailscale (node-pty 1.1.0, ws 8.23.2, xterm.js 6.0.0). An automated test compared three ways to keep a session across disconnects; then the developer used it on the phone.
- **Plain replay of recent output breaks.** After the buffer overflowed, or for a new viewer, the screen text looked right but the full-screen state was lost: after leaving `less`, all 24 rows were wrong. Replayed terminal queries made a late viewer answer again, the answer was typed into the shell, and a command was lost.
- **A server-side screen copy works.** A headless xterm fed all output, serialized for viewers that are too far behind, restored every reconnect and late join exactly.
- **Only a multiplexer survived a crash.** With GNU screen holding the session, `less` kept running when the server was killed (the first reattach failed, a retry worked). With the companion holding the PTY, the shell died with it.
- **Two viewers conflict.** One shared size: the last viewer's size applies to everyone, so with the Mac's 191-column tab attached, Claude was cut off on the 47-column phone. Every viewer answers terminal queries (2 answers when Claude started with both attached).
- **On the phone it's usable but cramped.** Typing, locking the phone (back immediately with exact catch-up), `less`, `top` and interactive `claude` worked, but only with a labelled key bar: the phone keyboard has no Esc, Tab, arrows or Ctrl, and the developer got stuck in `nano` without Ctrl+X. Claude was hard to read.
- Claude Code also has a built-in Remote Control that lets the Claude phone app drive a local session through Anthropic's servers (not tested here).

## Decision
1. **The phone terminal is a fallback view.** DevOS's phone app drives agents through its own views (status, output, approvals, ADR 0002/0010). The terminal is for watching or fixing something by hand.
2. **The companion holds each terminal's PTY and keeps a screen model of it**: a headless xterm fed all output, plus output offsets. A viewer that is slightly behind gets the output it missed; one that is too far behind, or new, gets a serialized screen and then the live stream. Plain replay alone is not used.
3. **One viewer owns the session's size and its answers to terminal queries**: the most recently active viewer. The companion resizes the PTY to that viewer and forwards terminal-query answers only from it; other viewers follow along without changing the size.
4. **Terminal sessions end if the companion restarts** (v1). Agent work doesn't live in these terminals (agents resume by session id, ADR 0003), so nothing is lost but a shell.
5. **The phone terminal page has a labelled key bar**: Esc, Tab, Shift+Tab, Ctrl+C, a sticky Ctrl, arrows (sent in the app's cursor-key mode) and Enter. It declares UTF-8, and its viewport resizes with the keyboard.
6. **Same security as ADR 0010**: bound only to the Tailscale address once the interface really has it (retry on `EADDRNOTAVAIL`), a token on the page, assets and WebSocket, and shells start without the companion's `CLAUDE*` environment variables.

## Alternatives considered
- **Plain replay buffer**: simplest, but spike 09 showed lost full-screen state and a lost command.
- **tmux / GNU screen for every session**: survives companion restarts and answers terminal queries itself, but it's another dependency (tmux isn't installed on the Mac), takes over scrollback, needs extra settings for Claude, and had attach races and a failed first reattach after a crash. Revisit if long-lived shells matter.
- **A separate PTY-holder process**: would survive companion restarts without tmux; more to build. Not tested.
- **Make the terminal the main phone UI for Claude**: too cramped on a phone (47 columns; Claude's diff panel wants 110) and too dependent on special keys.

## Consequences
+ Reconnects and late joins show exactly the right screen, including full-screen programs.
+ No extra tool to install; one place (the companion) owns the session and its output.
+ The phone has a working way to look and fix by hand.
− Shells are lost when the companion restarts or updates.
− The companion runs a headless terminal per session, a little memory and CPU.
− Other viewers see the active viewer's size (for example the Mac sees a narrow layout while the phone types).
? Revisit if: users keep long-running shells or REPLs (then tmux or a PTY-holder process); Claude Code's Remote Control covers what the phone needs for Claude sessions; or Claude turns out readable enough on the phone alone to be a main view.
