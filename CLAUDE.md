# DevOS: build phase

The real DevOS code. Plan: `docs/BUILD_PLAN.md`. Decisions: `docs/adr/` (follow them; propose a new ADR rather than silently diverging). Spike findings: `docs/SPIKES_SUMMARY.md` and `~/Code/devos-spikes/spikes/*/FINDINGS.md`.

## Layout
- `companion/`: TypeScript/Node, run with `tsx`. Agent SDK driving the installed `claude` (`~/.local/bin/claude`, ADR 0001).
- `phone/`: Flutter app (`dev.devos.devos_phone`).

## Rules
- **Agents started by the companion work only in `~/devos-spike-sandbox/`** during development. Never point them at my real projects without asking.
- **Commit or push only when I ask.**
- **Ask before** changing machine settings: `~/.claude/settings.json`, LaunchAgents, `pmset`, `sudo`, global installs. Back up first and note how to undo.
- **Network servers** bind to the Tailscale address or `127.0.0.1`, never `0.0.0.0`; anything that can run commands requires a random token. Stop test servers when done.
- **Keep Claude usage small** in tests (Haiku, short prompts); tell me before anything that runs many or long sessions.
- **Secrets** (Gemini key, tokens) go in the macOS Keychain or untracked env files, never in the repo.
- For Claude Code / Agent SDK behaviour, check https://code.claude.com/docs first; real behaviour wins over docs, and differences get noted.
