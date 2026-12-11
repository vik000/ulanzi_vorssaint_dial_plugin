#!/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
NAME='com.ulanzi.ulanzistudio.vorssaintdial.ulanziPlugin'
TARGET="$HOME/Library/Application Support/Ulanzi/UlanziDeck/Plugins/$NAME"
STATE="$HOME/Library/Application Support/VorssaintDialBridge"
AGENT="gui/$(id -u)/com.ulanzi.vorssaintdial.helper"
BACKUP="$STATE/backup-before-v098-$(date +%Y%m%d-%H%M%S)-$$"

[ "$(uname -s)" = Darwin ] || { echo 'This installer requires macOS.' >&2; exit 1; }
for f in manifest.json plugin/app.js; do
  [ -f "$TARGET/$f" ] && [ -f "$HERE/$NAME/$f" ] || { echo "Missing $f" >&2; exit 1; }
done
for f in helper.py config.json libcoreaudio_volume.dylib; do
  [ -f "$STATE/$f" ] || { echo "Existing bridge file missing: $f" >&2; exit 1; }
done
python3 - "$TARGET/manifest.json" <<'PYV'
import json,sys
m=json.load(open(sys.argv[1]))
assert m.get('UUID')=='com.ulanzi.ulanzistudio.vorssaintdial', 'Unexpected plugin UUID'
assert m.get('CodePath')=='plugin/app.html', 'Expected proven HTML runtime'
assert m.get('Version')=='0.9.7', 'This installer upgrades v0.9.7 only'
PYV
python3 -m py_compile "$HERE/bridge/helper.py"
if command -v node >/dev/null 2>&1; then node --check "$TARGET/plugin/app.js"; fi
if ! command -v xcrun >/dev/null 2>&1 || ! xcrun --find clang >/dev/null 2>&1; then
  echo 'Apple Command Line Tools required. Run xcode-select --install first.' >&2
  exit 1
fi
TMP_LIB="$(mktemp "$STATE/.media-v098.XXXXXX")"
trap 'rm -f "$TMP_LIB"' EXIT
xcrun clang -O2 -Wall -Wextra -fobjc-arc -dynamiclib \
  -framework AppKit -framework ApplicationServices \
  "$HERE/bridge/media_key_hud.m" -o "$TMP_LIB"
python3 - "$TMP_LIB" <<'PYV'
import ctypes,sys
lib=ctypes.CDLL(sys.argv[1]); lib.vb_media_preflight.argtypes=[]
lib.vb_media_preflight.restype=ctypes.c_int
lib.vb_media_send.argtypes=[ctypes.c_int,ctypes.c_int]
lib.vb_media_send.restype=ctypes.c_int
# Do NOT post any events during installation.
print('Native media-key bridge compiled; permission preflight:',lib.vb_media_preflight())
PYV
mkdir -p "$BACKUP"
cp -p "$TARGET/manifest.json" "$BACKUP/manifest.json"
cp -p "$STATE/helper.py" "$BACKUP/helper.py"
if [ -f "$STATE/libmedia_key_hud.dylib" ]; then
  cp -p "$STATE/libmedia_key_hud.dylib" "$BACKUP/libmedia_key_hud.dylib"
fi
# The Ulanzi app.js is intentionally not changed; its event handling works.
cp -p "$HERE/$NAME/manifest.json" "$TARGET/manifest.json"
cp -p "$HERE/bridge/helper.py" "$STATE/helper.py"
cp -p "$TMP_LIB" "$STATE/libmedia_key_hud.dylib"
chmod 700 "$STATE/libmedia_key_hud.dylib"
printf '%s\n' "$BACKUP" > "$STATE/last-v098-backup.txt"
if launchctl print "$AGENT" >/dev/null 2>&1; then
  launchctl kickstart -k "$AGENT"
else
  echo 'LaunchAgent is not running; start your existing helper before testing.'
fi
echo 'Installed v0.9.8: native macOS volume-key output, 80ms key hold.'
echo 'Restart Ulanzi Studio if the interface still shows the old version.'
echo 'IMPORTANT: the background helper may need separate macOS Events permission.'
echo 'Logs: ~/Library/Logs/VorssaintDialBridge-background.log'