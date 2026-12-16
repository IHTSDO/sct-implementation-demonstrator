#!/usr/bin/env bash
# Rebuild the openEHR demonstrator introduction video and copy it into the app.
#
# Usage: scripts/videos/openehr-demonstrator/build.sh <path to a videos-snomed checkout>
#
# Needs: the dev server running (npm start, http://localhost:4200), and a videos-snomed checkout
# with its requirements installed (see README.md next to this script).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
lib="$(cd "${1:?usage: build.sh <path to videos-snomed>}" && pwd)"
name=openehr-demonstrator
out="$repo/src/assets/openehr/video"

# 1. Landscape canvas and openEHR pronunciation (skipped when already applied).
if git -C "$lib" apply --check "$here/videos-snomed.patch" 2>/dev/null; then
  git -C "$lib" apply "$here/videos-snomed.patch"
fi

# 2. This video's source into the library's videos folder.
mkdir -p "$lib/videos/$name"
cp "$here"/{video.json,narration.md,index.base.html,capture.js} "$lib/videos/$name/"

# 3. Screenshots of the running demonstrator, then narration → timing → render → mix.
(cd "$lib" && node "videos/$name/capture.js" && ./build.sh "$name")

# 4. A web-sized copy and a poster frame for the front page.
ffmpeg -loglevel error -y -i "$lib/videos/$name/openehr-demonstrator-intro.mp4" \
  -c:v libx264 -crf 26 -preset slow -pix_fmt yuv420p -c:a copy -movflags +faststart "$out/openehr-demonstrator-intro.mp4"
ffmpeg -loglevel error -y -ss 3 -i "$lib/videos/$name/openehr-demonstrator-intro.mp4" \
  -frames:v 1 -vf scale=1280:-1 -q:v 4 "$out/openehr-demonstrator-intro.jpg"
echo "wrote $out/openehr-demonstrator-intro.mp4 and .jpg"
