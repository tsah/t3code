#!/bin/sh
# Fork-only: install the fork desktop app on this Mac as soon as the self-updater has built the
# tip of tsah/fork, without waiting for "Restart to update". Runs detached: it waits for the
# build, quits the app, swaps in the build (the self-updater's own install script), reopens it.
# Usage: scripts/fork-install-app.sh            (returns at once; log: selfupdate.log)
set -eu
repo="$(cd "$(dirname "$0")/.." && pwd)"
home_dir="$HOME/dev/t3code-fork-home"
out="$home_dir/selfupdate-build"
app="/Applications/T3 Code (Fork).app"
log="$home_dir/selfupdate.log"

if [ "${1:-}" != "--detached" ]; then
  perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' /bin/sh "$0" --detached </dev/null >>"$log" 2>&1 &
  echo "Installing the fork app once tsah/fork is built; log: $log"
  exit 0
fi

tip="$(git -C "$repo" rev-parse tsah/fork)"
echo "=== $(date) install-when-built waiting for $tip"
# The app's self-updater checks every 10 minutes and builds in a few; give it 30.
i=0
until [ "$(cat "$out/BUILT_COMMIT" 2>/dev/null || true)" = "$tip" ]; do
  i=$((i + 1))
  if [ "$i" -gt 180 ]; then echo "no build of $tip after 30 minutes; not installing"; exit 1; fi
  sleep 10
done
zip="$(ls "$out"/*.zip | head -n 1)"
pid="$(ps -ax -o pid=,command= | grep -F "$app/Contents/MacOS/" | grep -v -e grep -e ' --require' | awk 'NR==1 {print $1}')"
[ -n "$pid" ] || { echo "the app is not running; open it to install $tip"; exit 1; }

script="$home_dir/selfupdate-install.sh"
node -e '
const fs = require("fs");
const source = fs.readFileSync(process.argv[1], "utf8");
fs.writeFileSync(process.argv[2], source.match(/export const INSTALL_SCRIPT = String\.raw`([\s\S]*?)`;/)[1], { mode: 0o755 });
' "$repo/apps/desktop/src/fork/selfUpdate/forkSelfUpdate.logic.ts" "$script"
/bin/sh "$script" "$pid" "$zip" "$app" "$home_dir/backups/T3 Code (Fork)-previous.app" "$log" &
sleep 1
osascript -e "tell application \"$app\" to quit"
wait
echo "=== $(date) install-when-built done for $tip"
