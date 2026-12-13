# ADR 0001: Drive the user's installed Claude Code, not the SDK's bundled binary

## Status
Accepted (2026-12-07). The developer reviewed the first draft and set the rules for versions, finding the binary, and weekly updates. Two smaller details use the defaults at the end.

## Context
Spike 00 (`spikes/00-setup/FINDINGS.md`) found that `@anthropic-ai/claude-agent-sdk` pulls in a 400 MB native Claude Code binary as an optional dependency and uses it by default. It's pinned to the SDK release ("updating the SDK is how you update the CLI", per the docs), so it sits beside the `claude` the developer already uses and updates separately. The developer chose to use the installed Claude Code instead, and wants older and newer CLI versions handled gracefully.

Facts from spike 00 (SDK 0.3.337, macOS 26.6.2, 2026-12-07):
- Skipping the binary is supported: omit optional dependencies and set `pathToClaudeCodeExecutable`. The TypeScript SDK never searches `PATH`; a missing or wrong path fails at once with a clear error.
- **Older CLI, current SDK:** CLI 2.1.142, 2.1.200, 2.1.250, 2.1.300, 2.1.319, 2.1.328, 2.1.333 and 2.1.337 all completed the startup handshake with SDK 0.3.337. 2.1.142 (May 2026) and 2.1.319 also completed a real one-turn run (`result/success`, "ok").
- **Newer CLI, older SDK:** SDKs 0.2.141 through 0.3.330 all completed the handshake with CLI 2.1.337, and 0.2.141 completed a real turn.
- Only the handshake and a tool-less turn were tested across versions. Tools, approvals, resume and interrupt weren't.
- CLIs older than about 2.1.296 don't report their version in `initializationResult()`. `claude --version` works on every version, and the `init` message carries it too.
- Old CLIs send fewer message types (2.1.142 has no `system/thinking_tokens`).
- Claude Code releases come about every 2 days (2.1.330 on 2026-11-20, 2.1.337 on 2026-12-04).
- The native installer's PATH line goes in `~/.zshrc`, which only an **interactive** shell reads. `zsh -lc 'command -v claude'` found nothing; `zsh -ilc` found it in about 440 ms.

## Decision
1. **Use the installed binary.** Every `query()` passes `pathToClaudeCodeExecutable`. DevOS never ships or installs the bundled binary. In the shipped app, the packager excludes the `@anthropic-ai/claude-agent-sdk-*` platform packages. In dev, use `omit=optional` and list any other native packages the tools need explicitly (see Consequences).

2. **Find `claude`.**
   - Try the default first: `~/.local/bin/claude` (native installer). Then other known install locations: `/opt/homebrew/bin/claude`, `/usr/local/bin/claude`, and the legacy `~/.claude/local/claude`. Then ask the user's shell with `$SHELL -ilc 'command -v claude'` (interactive, so `~/.zshrc` is read; stdin closed; 5 s timeout).
   - If none of those works, **ask the user for the path**, and clean up common mistakes before giving up: surrounding spaces and quotes, `file://` URLs (from drag-and-drop), backslash-escaped spaces, `~`, `$HOME` and `${HOME}`, a trailing slash, a folder instead of the file (try `folder/claude` and `folder/bin/claude`), a path relative to home, and pasted `claude: aliased to /path` output.
   - Accept a path only if it's an executable file and `--version` prints `X.Y.Z (Claude Code)`.
   - If every combination fails, say so plainly. Either "Couldn't find Claude Code at <what you typed>", or "Found a file at <path>, but it isn't Claude Code". Then give three tips:
     1. Run `which -a claude` in Terminal and paste the path it prints.
     2. If that prints nothing, install Claude Code: `curl -fsSL https://claude.ai/install.sh | bash`.
     3. If Terminal says "command not found", add `~/.local/bin` to PATH in `~/.zshrc` and open a new Terminal window.
   - Save the stable path (the symlink). If the user gives a path inside `~/.local/share/claude/versions/`, accept it but warn that updates won't apply.

3. **Version rules.** DevOS ships with a **tested range** of CLI versions for its SDK version. Today that's 2.1.142 to 2.1.337. Detect the version with `claude --version`, then:
   - **Newest tested version:** start normally.
   - **Older, but inside the tested range:** start normally, and show a gentle note: "A newer Claude Code is available. We recommend updating: `claude update`."
   - **Newer than the newest tested:** warn: "DevOS hasn't been tested with Claude Code X yet, so it may not work. Continue anyway?" If the user continues, start the session. We keep updating DevOS to stay compatible.
   - In every case, run the startup handshake (about 200 ms, no prompt) before the first session. If it fails, show the error and the update tip instead of a broken session.

4. **Keep the gap small.** Accepted by the developer.
   - Update the SDK **weekly**, and re-verify the tested range on every update: run the handshake plus one tiny turn against the oldest and newest CLI in the range. (Older CLI binaries can be fetched from `@anthropic-ai/claude-agent-sdk-darwin-arm64@0.3.N`, which contains Claude Code 2.1.N.)
   - Run a **nightly smoke test** against the latest CLI, and add it to the tested range when it passes.
   - Event handling ignores unknown message types and fields, doesn't depend on any optional message type, and catches the exception the SDK throws after an error `result`.

## Alternatives considered
- **Use the bundled binary (SDK default):** exact match, nothing to detect. Rejected: about 400 MB per platform, and a second Claude Code that differs from the developer's own and updates on our schedule.
- **Download the matching CLI on first run:** small installer and an exact match. Rejected for now: still a second copy, and it needs our own download and update code.
- **Look in PATH only:** not possible. The TypeScript SDK doesn't search `PATH`, a LaunchAgent's `PATH` lacks `~/.local/bin`, and a login shell without `-i` doesn't read `~/.zshrc`.
- **Block old CLIs below the SDK's matching version (the first draft):** rejected by the developer, because tested older versions work.

## Consequences
+ The app is about 400 MB smaller. DevOS uses the same Claude Code, login and settings as the developer's terminal, and CLI fixes arrive without a DevOS release.
+ Users who don't update Claude Code aren't blocked.
− We don't control the CLI version. An auto-update can break us between weekly releases. The handshake and the "not tested yet" warning make that visible; they can't prevent it.
− Each SDK update could drop support for old CLIs, so the tested range must be re-checked every week. The floor may rise.
− **`omit=optional` is blunt.** It removed TypeScript 7's native compiler (`@typescript/typescript-darwin-arm64`), which broke `tsc` ("Unable to resolve @typescript/typescript-darwin-arm64"). The dev setup now lists that package explicitly. esbuild survived only because it downloads its binary as a fallback. For the real build, exclude the Claude package specifically: in the packager, or with pnpm's `ignoredOptionalDependencies`.
− The shell lookup can take about 0.5 s and runs the user's `~/.zshrc`. Do it once and save the result; don't run it on every start.

## Details settled with defaults (developer moved on without objecting, 2026-12-07)
- **How often to show "not tested yet":** Claude Code updates about every 2 days and DevOS weekly, so this warning would come up often. Default: ask **once per new CLI version**, remember "Continue", and drop the warning once that version joins the tested range.
- **Older than the oldest tested version** (below 2.1.142 today): not covered by the rules above. Default: the same "may not work, continue anyway?" warning, plus "Updating will fix this: `claude update`".
