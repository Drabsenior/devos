#!/bin/bash
# Installs the DevOS companion as a per-user LaunchAgent (ADR 0006): starts at login, restarts if it crashes,
# runs as this user (no root). Tool paths come from the login shell, resolved now and written into the plist.
# Undo: scripts/uninstall-launchagent.sh
set -euo pipefail
LABEL=dev.devos.companion
DIR="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGDIR="$HOME/Library/Logs/DevOS"

case "$DIR" in "$HOME/Documents"*|"$HOME/Desktop"*|"$HOME/Downloads"*|"$HOME/Library/Mobile Documents"*)
  echo "The companion is in a protected folder ($DIR): a LaunchAgent can't read it without Full Disk Access. Move it first." >&2; exit 1;; esac

# Resolve tools from the login shell (launchd's own PATH is bare: spike 05).
OUT=$(zsh -lic 'echo __P__; for t in node claude git; do command -v $t || echo "missing:$t"; done; echo __E__' 2>/dev/null | sed -n '/__P__/,/__E__/p' | sed '1d;$d')
if grep -q '^missing:' <<<"$OUT"; then echo "Not found in your login shell: $(grep '^missing:' <<<"$OUT" | cut -d: -f2 | xargs)" >&2; exit 1; fi
NODE=$(sed -n 1p <<<"$OUT")
P=""
for f in $OUT; do d=$(dirname "$f"); case ":$P:" in *":$d:"*) ;; *) P="${P:+$P:}$d";; esac; done
# Agents' shell commands need the usual tools too (Homebrew, Docker's CLI).
for d in /opt/homebrew/bin /usr/local/bin /usr/bin /bin /usr/sbin /sbin; do case ":$P:" in *":$d:"*) ;; *) P="$P:$d";; esac; done

# Built-in Tailscale (ADR 0014): build its helper when Go is installed; without it the companion uses the Tailscale app.
if [ ! -x "$DIR/bin/devos-tailnet" ]; then
  GO=$(zsh -lic 'command -v go' 2>/dev/null | tail -1 || true)
  if [ -n "$GO" ] && [ -x "$GO" ]; then (cd "$DIR/tailnet" && "$GO" build -trimpath -o ../bin/devos-tailnet .)
  else echo "Go not found: built-in Tailscale stays off (the Tailscale app is used instead)."; fi
fi

mkdir -p "$LOGDIR" && chmod 700 "$LOGDIR"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>--disable-warning=ExperimentalWarning</string>
    <string>--import</string><string>tsx</string>
    <string>src/main.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$P</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOGDIR/companion.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/companion.log</string>
</dict>
</plist>
PL
plutil -lint "$PLIST" >/dev/null
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed $PLIST"
echo "  node: $NODE"
echo "  PATH: $P"
echo "  log:  $LOGDIR/companion.log"
echo "Restart after code changes: launchctl kickstart -k gui/$(id -u)/$LABEL"
