#!/bin/sh
# Registers the native messaging host with Chrome. Re-run after editing host/m3u82mp4_host.py.
set -e
cd "$(dirname "$0")"
EXT_ID=ajipnhikjefgdfiameiidhjdnalmibne # derived from "key" in extension/manifest.json

command -v /opt/homebrew/bin/ffmpeg >/dev/null || command -v ffmpeg >/dev/null || {
  echo "ffmpeg がありません: brew install ffmpeg" >&2; exit 1; }

# Copied out of ~/Documents so Chrome does not need macOS "Documents folder" access to run it.
APP="$HOME/Library/Application Support/m3u82mp4"
mkdir -p "$APP"
cp host/m3u82mp4_host.py "$APP/"
chmod +x "$APP/m3u82mp4_host.py"

DEST="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
mkdir -p "$DEST"
/usr/bin/python3 -c 'import json,sys; json.dump({"name":"com.m3u82mp4.host","description":"m3u82mp4","path":sys.argv[1],"type":"stdio","allowed_origins":["chrome-extension://%s/" % sys.argv[2]]}, open(sys.argv[3],"w"), indent=2)' \
  "$APP/m3u82mp4_host.py" "$EXT_ID" "$DEST/com.m3u82mp4.host.json"

echo "登録しました: $DEST/com.m3u82mp4.host.json"
echo "次に chrome://extensions → デベロッパーモード ON → 「パッケージ化されていない拡張機能を読み込む」→ $(pwd)/extension"
