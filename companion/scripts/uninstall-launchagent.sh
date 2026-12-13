#!/bin/bash
# Removes the DevOS companion LaunchAgent. Keeps its data (companion/data) and log (~/Library/Logs/DevOS).
LABEL=dev.devos.companion
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null && echo "Stopped $LABEL" || echo "$LABEL was not running"
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist" && echo "Removed ~/Library/LaunchAgents/$LABEL.plist"
