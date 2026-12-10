#!/usr/bin/env bash
# Fork-only: build the CLI archive from origin/tsah/fork and install it as this machine's `t3`
# and background service (Linux server installs such as puffin, which have no self-update).
# Follows release-desktop.yml's CLI archive steps; builds in a separate clean worktree.
# Usage: scripts/fork-install-cli.sh [--no-install]   Log: ~/dev/t3code-fork-home/install-cli.log
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
home_dir="$HOME/dev/t3code-fork-home"
build="$home_dir/build-worktree"
t3_home="${T3CODE_HOME:-$HOME/.t3}"
install=true
[ "${1:-}" = "--no-install" ] && install=false

mkdir -p "$home_dir"
exec > >(tee -a "$home_dir/install-cli.log") 2>&1
echo "=== $(date -u +%FT%TZ) fork-install-cli"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) platform=linux arch=x64 rust_target=x86_64-unknown-linux-gnu ;;
  Linux-aarch64) platform=linux arch=arm64 rust_target=aarch64-unknown-linux-gnu ;;
  *) echo "Only Linux is supported; macOS uses the desktop app's self-update." >&2; exit 1 ;;
esac

git -C "$repo" fetch -q origin tsah/fork
if [ ! -d "$build/.git" ] && [ ! -f "$build/.git" ]; then
  git -C "$repo" worktree add -q --detach "$build" origin/tsah/fork
fi
cd "$build"
git reset -q --hard
git clean -qfdx -e node_modules -e native/resource-monitor/target
git checkout -q --detach origin/tsah/fork
commit="$(git rev-parse --short HEAD)"

node_version="$(node -p 'require("./package.json").engines.node')"
run() { mise exec "node@${node_version}" -- "$@"; }
base="$(node -p 'require("./apps/server/package.json").version')"
version="${base%%-*}-fork.$(date -u +%Y%m%d%H%M)"
echo "Building t3 ${version} from ${commit} with Node ${node_version}"

# The archive step's `vp install` needs the exact pnpm in packageManager, in the build's Node.
pnpm_version="$(node -p 'require("./package.json").packageManager.split("@")[1]')"
node_bin="$(mise where "node@${node_version}")/bin"
if [ "$("$node_bin/pnpm" --version 2>/dev/null)" != "$pnpm_version" ]; then
  run npm install -g "pnpm@${pnpm_version}"
fi
export PATH="$build/node_modules/.bin:$node_bin:$PATH"
run pnpm install --frozen-lockfile
run node scripts/update-release-package-versions.ts "$version"
run vp run build:desktop:bundle
cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml --target "$rust_target"
run node scripts/apply-web-brand-assets.ts production apps/server/dist/client
run node apps/server/scripts/cli.ts build-exe --verbose

monitor="$(mktemp -d)"
trap 'rm -rf "$monitor"' EXIT
mkdir -p "$monitor/${platform}-${arch}"
cp "native/resource-monitor/target/${rust_target}/release/t3-resource-monitor" "$monitor/${platform}-${arch}/"
rm -rf release-cli
run node scripts/build-cli-archive.ts --platform "$platform" --arch "$arch" --version "$version" \
  --resource-monitor-dir "$monitor" --output-dir release-cli
archive="$(ls release-cli/*.tar.gz)"
run node scripts/smoke-cli-archive.ts --archive "$archive" --expect-version "$version"
echo "Built $archive"
"$install" || exit 0

# Same layout as scripts/install.sh: <T3 home>/runtime/versions/<version>.
versions="$t3_home/runtime/versions"
mkdir -p "$versions"
staging="$(mktemp -d "$versions/.staging-XXXXXX")"
tar -xzf "$archive" -C "$staging" --strip-components=1
"$staging/t3" --version
printf '%s\n' "$version" > "$staging/.install-complete"
rm -rf "${versions:?}/$version"
mv "$staging" "$versions/$version"
"$versions/$version/t3" install
"$versions/$version/t3" service install
echo "Installed t3 ${version} (${commit})"
