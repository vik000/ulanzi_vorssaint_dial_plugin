#!/bin/bash
set -euo pipefail
NAME='com.ulanzi.ulanzistudio.vorssaintdial.ulanziPlugin'
TARGET="$HOME/Library/Application Support/Ulanzi/UlanziDeck/Plugins/$NAME"
STATE="$HOME/Library/Application Support/VorssaintDialBridge"
AGENT="gui/$(id -u)/com.ulanzi.vorssaintdial.helper"
[ -f "$STATE/last-v098-backup.txt" ] || { echo 'No v0.9.8 backup found' >&2; exit 1; }
BACKUP="$(cat "$STATE/last-v098-backup.txt")"
[ -f "$BACKUP/manifest.json" ] && [ -f "$BACKUP/helper.py" ] || { echo 'Backup incomplete' >&2; exit 1; }
python3 - "$TARGET/manifest.json" <<'PYV'
import json,sys
assert json.load(open(sys.argv[1]))['Version']=='0.9.8', 'Expected v0.9.8; refusing rollback'
PYV
cp -p "$BACKUP/manifest.json" "$TARGET/manifest.json"
cp -p "$BACKUP/helper.py" "$STATE/helper.py"
if [ -f "$BACKUP/libmedia_key_hud.dylib" ]; then
  cp -p "$BACKUP/libmedia_key_hud.dylib" "$STATE/libmedia_key_hud.dylib"
else
  rm -f "$STATE/libmedia_key_hud.dylib"
fi
if launchctl print "$AGENT" >/dev/null 2>&1; then launchctl kickstart -k "$AGENT"; fi
echo 'Restored v0.9.7. Restart Ulanzi Studio.'