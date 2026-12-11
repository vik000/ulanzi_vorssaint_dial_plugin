#!/bin/bash
# Fresh, per-user installation for macOS. No administrator privileges required.
# Ulanzi HTML SDK files are fetched from a fixed revision and Git blob SHAs checked.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
NAME='com.ulanzi.ulanzistudio.vorssaintdial.ulanziPlugin'
SRC="$HERE/$NAME"
TARGET_DIR="$HOME/Library/Application Support/Ulanzi/UlanziDeck/Plugins"
TARGET="$TARGET_DIR/$NAME"
STATE="$HOME/Library/Application Support/VorssaintDialBridge"
LAUNCH_LABEL='com.ulanzi.vorssaintdial.helper'
AGENT_PLIST="$HOME/Library/LaunchAgents/$LAUNCH_LABEL.plist"
LOGDIR="$HOME/Library/Logs"
DOMAIN="gui/$(id -u)"
REV='550ab80c69285ecf259bd494a7fff767c14f0c0f'
BASE="https://raw.githubusercontent.com/UlanziTechnology/UlanziDeckPlugin-SDK/$REV/demo/com.ulanzi.analogclock.ulanziPlugin/libs/js"

[ "$(uname -s)" = 'Darwin' ] || { echo 'macOS required' >&2; exit 1; }
for cmd in curl uuidgen python3 xcrun launchctl plutil shasum; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "Missing command: $cmd" >&2; exit 1; }
done
xcrun --find clang >/dev/null 2>&1 || {
  echo 'Apple Command Line Tools required: run xcode-select --install first.' >&2
  exit 1
}
[ -f "$SRC/manifest.json" ] && [ -f "$HERE/bridge/helper.py" ] || {
  echo 'Run from the downloaded repository; source files are missing.' >&2; exit 1
}
[ ! -e "$TARGET" ] && [ ! -e "$STATE/config.json" ] && [ ! -e "$AGENT_PLIST" ] || {
  echo 'An existing installation was found. This script does not overwrite it.' >&2
  echo 'Back up and remove the old installation only if you intend a fresh install.' >&2
  exit 1
}

verify_blob() {
  local file="$1" expected="$2" length actual
  length="$(wc -c < "$file" | tr -d ' ')"
  actual="$( (printf 'blob %s\000' "$length"; cat "$file") | shasum -a 1 | awk '{print $1}')"
  [ "$actual" = "$expected" ] || { echo "SDK integrity mismatch: $file" >&2; exit 1; }
}
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cp -R "$SRC" "$TMP/$NAME"
mkdir -p "$TMP/$NAME/libs/js"
while read -r filename sha; do
  curl --fail --location --silent --show-error --retry 2 --max-time 30 \
    "$BASE/$filename" -o "$TMP/$NAME/libs/js/$filename"
  verify_blob "$TMP/$NAME/libs/js/$filename" "$sha"
done <<'SDK_FILES'
constants.js 7cda7d833e96ac7a0c668c023b806bd78185da8e
eventEmitter.js 90c6ea9665456f82e54e85d4ab9c821a52a70887
timers.js 98e46edf8790eab139196c0e10a54f29466ac990
utils.js 8592b9268f1d1d9c804e3c6e9b8ba214c5b8b094
ulanziApi.js e6bc04b25b7c8e2e43eef2c49f2c8f347f7b6f38
SDK_FILES
curl --fail --location --silent --show-error --retry 2 --max-time 30 \
  "https://raw.githubusercontent.com/UlanziTechnology/UlanziDeckPlugin-SDK/$REV/LICENSE" \
  -o "$TMP/$NAME/SDK_LICENSE.txt"
verify_blob "$TMP/$NAME/SDK_LICENSE.txt" 261eeb9e9f8b2b4b0d119366dda99c6fd7d35c64

TOKEN="$(uuidgen | tr -d '-')$(uuidgen | tr -d '-')"
cat > "$TMP/$NAME/plugin/bridge-config.js" <<JS
window.VORSSAINT_BRIDGE = Object.freeze({port: 49327, token: '$TOKEN'});
JS
python3 -m py_compile "$HERE/bridge/helper.py"
xcrun clang -O2 -Wall -Wextra -fobjc-arc -dynamiclib \
  -framework AppKit -framework ApplicationServices \
  "$HERE/bridge/media_key_hud.m" -o "$TMP/libmedia_key_hud.dylib"
PYTHON="$(python3 -c 'import sys; print(sys.executable)')"
"$PYTHON" - "$TMP/libmedia_key_hud.dylib" <<'PY'
import ctypes,sys
lib=ctypes.CDLL(sys.argv[1])
lib.vb_media_preflight.argtypes=[]
lib.vb_media_preflight.restype=ctypes.c_int
print('Native media-key permission preflight:',lib.vb_media_preflight())
PY

mkdir -p "$TARGET_DIR" "$STATE" "$HOME/Library/LaunchAgents" "$LOGDIR"
cp -p "$HERE/bridge/helper.py" "$STATE/helper.py"
cp -p "$TMP/libmedia_key_hud.dylib" "$STATE/libmedia_key_hud.dylib"
cp -p "$HERE/bridge/rotation.json" "$STATE/rotation.json"
printf '{"token":"%s","port":49327}\n' "$TOKEN" > "$STATE/config.json"
chmod 600 "$STATE/config.json"
chmod 700 "$STATE/libmedia_key_hud.dylib"
mv "$TMP/$NAME" "$TARGET"

# LaunchAgent starts the helper at login, independently of Terminal.
"$PYTHON" - "$AGENT_PLIST" "$PYTHON" "$STATE/helper.py" "$STATE/config.json" "$LOGDIR" "$LAUNCH_LABEL" <<'PY'
import plistlib,sys
path,python,helper,config,logs,label=sys.argv[1:]
payload={
 'Label':label,
 'ProgramArguments':[python,'-u',helper,'--config',config],
 'RunAtLoad':True,'KeepAlive':True,
 'StandardOutPath':logs+'/VorssaintDialBridge-background.log',
 'StandardErrorPath':logs+'/VorssaintDialBridge-background-error.log',
}
with open(path,'wb') as f: plistlib.dump(payload,f)
PY
plutil -lint "$AGENT_PLIST"
launchctl bootstrap "$DOMAIN" "$AGENT_PLIST"
launchctl kickstart -k "$DOMAIN/$LAUNCH_LABEL"
echo
printf '%s\n' \
 'Installed Vorssaint Dial Bridge v0.9.8.' \
 'Restart Ulanzi Studio and assign "Vorssaint radial menu dial (Mac helper)" to the knob.' \
 'Run Ulanzi Studio and Vorssaint (they may stay in the background).' \
 'If macOS asks for input-event or Automation permission, review and grant it to the relevant helper.' \
 "Logs: $LOGDIR/VorssaintDialBridge-background.log"
