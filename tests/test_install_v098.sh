#!/bin/bash
set -euo pipefail
PKG="$(cd "$(dirname "$0")/.." && pwd)"
PREVIOUS='/mnt/data/vorssaint-low-latency-v097'
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export HOME="$TMP/home"
STATE="$HOME/Library/Application Support/VorssaintDialBridge"
NAME='com.ulanzi.ulanzistudio.vorssaintdial.ulanziPlugin'
TARGET="$HOME/Library/Application Support/Ulanzi/UlanziDeck/Plugins/$NAME"
mkdir -p "$TARGET/plugin" "$STATE" "$TMP/shim"
cp "$PREVIOUS/$NAME/manifest.json" "$TARGET/manifest.json"
cp "$PREVIOUS/$NAME/plugin/app.js" "$TARGET/plugin/app.js"
cp "$PREVIOUS/bridge/helper.py" "$STATE/helper.py"
printf 'previous coreaudio library\n' > "$STATE/libcoreaudio_volume.dylib"
printf '{"token":"%s","port":49327}\n' 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' > "$STATE/config.json"
cp "$TARGET/manifest.json" "$TMP/before_manifest"
cp "$STATE/helper.py" "$TMP/before_helper"
cp "$TARGET/plugin/app.js" "$TMP/before_app"
cat > "$TMP/fake.c" <<'EOF_C'
int vb_media_preflight(void){return 1;}
int vb_media_send(int sign,int hold){return sign && hold ? 0 : -1;}
EOF_C
cat > "$TMP/shim/uname" <<'EOF_S'
#!/bin/bash
echo Darwin
EOF_S
cat > "$TMP/shim/xcrun" <<'EOF_S'
#!/bin/bash
if [ "${1:-}" = '--find' ]; then echo /usr/bin/clang; exit 0; fi
if [ "${1:-}" = 'clang' ]; then
  output=''
  while [ "$#" -gt 0 ]; do
    if [ "$1" = '-o' ]; then shift; output="$1"; fi
    shift
  done
  gcc -shared -fPIC -x c "$MOCK_C" -o "$output"
  exit 0
fi
exit 1
EOF_S
cat > "$TMP/shim/launchctl" <<'EOF_S'
#!/bin/bash
exit 1
EOF_S
chmod +x "$TMP/shim/"*
export MOCK_C="$TMP/fake.c" PATH="$TMP/shim:$PATH"
(cd "$PKG" && bash ./install_upgrade.command)
python3 - "$TARGET/manifest.json" <<'PYV'
import json,sys
assert json.load(open(sys.argv[1]))['Version']=='0.9.8'
PYV
[ -f "$STATE/libmedia_key_hud.dylib" ]
grep -q 'class NativeMediaDispatcher' "$STATE/helper.py"
[ -f "$STATE/libcoreaudio_volume.dylib" ]
(cd "$PKG" && bash ./rollback.command)
cmp "$TMP/before_manifest" "$TARGET/manifest.json"
cmp "$TMP/before_helper" "$STATE/helper.py"
cmp "$TMP/before_app" "$TARGET/plugin/app.js"
[ ! -f "$STATE/libmedia_key_hud.dylib" ]
[ -f "$STATE/libcoreaudio_volume.dylib" ]
echo 'v0.9.8 simulated upgrade and rollback passed'
