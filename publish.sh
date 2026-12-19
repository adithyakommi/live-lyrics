#!/bin/bash
# Rebuilds the song database from ./songs (if there are any) and publishes the app.
# usage: ./publish.sh
set -euo pipefail
cd "$(dirname "$0")"
if compgen -G "songs/*" > /dev/null; then
  node tools/index-songs.mjs songs
fi
git add -A
git commit -qm "Update app and song database" || echo "(nothing new to commit)"
git push -q origin main
git push -q origin "$(git subtree split --prefix app main)":refs/heads/gh-pages --force
echo "Published. Open the app on your iPhone (on WiFi) and it updates itself."
