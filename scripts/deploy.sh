#!/bin/sh
# Publish the built app (dist/) to the main branch, which GitHub Pages serves.
# Source lives on this branch; main only holds the built site plus the legacy single-file app.
set -e
SRC_SHA=$(git rev-parse --short HEAD)
TMP=$(mktemp -d)
git fetch -q origin main
git worktree add -q "$TMP" origin/main
trap 'git worktree remove --force "$TMP"' EXIT
LEGACY_SRC="legacy/Clearway.html"
cd "$TMP"
git rm -rq --ignore-unmatch . >/dev/null
cd - >/dev/null
cp -R dist/. "$TMP/"
cp "$LEGACY_SRC" "$TMP/legacy.html"
touch "$TMP/.nojekyll"
cat > "$TMP/README.md" <<MD
# Clearway (published site)

This branch holds only the built app that GitHub Pages serves.
The source is on the \`rebuild\` branch. To publish, run \`npm run deploy\` there.

- App: https://segunoriade1-lang.github.io/Clearway/
- Original single-file version: https://segunoriade1-lang.github.io/Clearway/legacy.html

Built from rebuild@$SRC_SHA.
MD
cd "$TMP"
git add -A
git -c user.name="segunoriade1-lang" -c user.email="segunoriade1-lang@users.noreply.github.com" commit -q -m "Publish Clearway 2 from rebuild@$SRC_SHA

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01SExNhAEvYxNPaZdoUdYUy4"
git -c push.negotiate=true push -q origin HEAD:main
echo "Published rebuild@$SRC_SHA to main"
