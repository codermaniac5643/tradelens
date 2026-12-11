#!/bin/zsh
# Install (or remove) a macOS launchd job that runs scripts/daily_refresh.sh every day.
#   scripts/install_daily_refresh.sh            # 18:30 local time
#   scripts/install_daily_refresh.sh 19 15      # 19:15 local time
#   scripts/install_daily_refresh.sh --remove
set -e
LABEL="com.tradelens.daily-refresh"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
if [[ "$1" == "--remove" ]]; then
  rm -f "$PLIST"; echo "Removed $LABEL"; exit 0
fi
HOUR="${1:-18}"; MINUTE="${2:-30}"
# launchd runs the real interpreter (not a shell script): macOS privacy rules then ask about one app, Python
PY="$(cd "$ROOT" && python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' .venv/bin/python)"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>$PY</string><string>-W</string><string>ignore</string>
    <string>-m</string><string>post_analysis.app.refresh</string><string>refresh</string><string>--log</string>
  </array>
  <key>EnvironmentVariables</key><dict><key>PYTHONPATH</key><string>$ROOT/src</string></dict>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>$HOUR</integer><key>Minute</key><integer>$MINUTE</integer></dict>
  <key>StandardOutPath</key><string>/tmp/$LABEL.out</string>
  <key>StandardErrorPath</key><string>/tmp/$LABEL.err</string>
</dict>
</plist>
PLIST
launchctl bootstrap "gui/$(id -u)" "$PLIST"
printf "Installed %s: every day at %02d:%02d. Log: %s/data/cache/refresh.log\n" "$LABEL" "$HOUR" "$MINUTE" "$ROOT"
