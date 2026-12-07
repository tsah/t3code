// Fork-only: pure decisions for the local self-update (build tsah/fork from source, swap the app).
import type { DesktopUpdateState } from "@t3tools/contracts";

export interface ForkCommit {
  readonly sha: string;
  /** Subjects of the commits the update brings, newest first (capped). */
  readonly subjects: ReadonlyArray<string>;
  readonly count: number;
}

export type ForkSelfUpdatePhase =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Available"; readonly target: ForkCommit }
  | { readonly _tag: "Building"; readonly target: ForkCommit }
  | { readonly _tag: "Ready"; readonly target: ForkCommit; readonly zipPath: string }
  | { readonly _tag: "Failed"; readonly target: ForkCommit };

export const shortSha = (sha: string) => sha.slice(0, 7);

const sameCommit = (a: string, b: string) => {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  return x.startsWith(y) || y.startsWith(x);
};

/**
 * The running build is behind when the branch tip differs and the running commit is an ancestor
 * of it, so a checkout that moved backwards or sideways offers nothing.
 */
export function isForkUpdateAvailable(input: {
  readonly runningCommit: string;
  readonly tipSha: string;
  readonly runningIsAncestor: boolean;
}): boolean {
  return !sameCommit(input.runningCommit, input.tipSha) && input.runningIsAncestor;
}

/** `tip` is null when the running build is current. `build` asks the caller to start a build. */
export function planAfterCheck(
  phase: ForkSelfUpdatePhase,
  tip: ForkCommit | null,
  autoBuild: boolean,
): { readonly phase: ForkSelfUpdatePhase; readonly build: boolean } {
  // A running build finishes first; the caller checks again afterwards.
  if (phase._tag === "Building") return { phase, build: false };
  if (tip === null) return { phase: { _tag: "Idle" }, build: false };
  if (phase._tag !== "Idle" && sameCommit(phase.target.sha, tip.sha)) {
    // A failed commit is retried by the user, not every poll.
    return { phase, build: false };
  }
  return autoBuild
    ? { phase: { _tag: "Building", target: tip }, build: true }
    : { phase: { _tag: "Available", target: tip }, build: false };
}

/** The user asked to build (the update button, or retry after a failure). */
export function planManualBuild(phase: ForkSelfUpdatePhase): {
  readonly phase: ForkSelfUpdatePhase;
  readonly build: boolean;
} {
  return phase._tag === "Available" || phase._tag === "Failed"
    ? { phase: { _tag: "Building", target: phase.target }, build: true }
    : { phase, build: false };
}

export function planAfterBuild(target: ForkCommit, zipPath: string | null): ForkSelfUpdatePhase {
  return zipPath === null ? { _tag: "Failed", target } : { _tag: "Ready", target, zipPath };
}

/** Maps the fork phase onto upstream's update state so the normal update button drives it. */
export function toDesktopUpdateState(
  base: DesktopUpdateState,
  phase: ForkSelfUpdatePhase,
  options: {
    readonly checking: boolean;
    readonly checkedAt: string | null;
    readonly logPath: string;
  },
): DesktopUpdateState {
  const common: DesktopUpdateState = {
    ...base,
    enabled: true,
    checkedAt: options.checkedAt,
    availableVersion: null,
    downloadedVersion: null,
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
  if (phase._tag === "Idle") {
    return {
      ...common,
      status: options.checking ? "checking" : options.checkedAt === null ? "idle" : "up-to-date",
    };
  }
  const version = shortSha(phase.target.sha);
  const withTarget: DesktopUpdateState = {
    ...common,
    availableVersion: version,
    releaseNotes: [{ version, items: [...phase.target.subjects], totalItems: phase.target.count }],
  };
  switch (phase._tag) {
    case "Available":
      return { ...withTarget, status: "available" };
    case "Building":
      return { ...withTarget, status: "downloading", message: `Building fork update ${version}` };
    case "Ready":
      return { ...withTarget, status: "downloaded", downloadedVersion: version };
    case "Failed":
      return {
        ...withTarget,
        status: "error",
        errorContext: "download",
        canRetry: true,
        message: `Building fork update ${version} failed. See ${options.logPath}`,
      };
  }
}

/** `/Applications/X.app/Contents/MacOS/X` -> `/Applications/X.app`; null outside a bundle. */
export function bundlePathFromExecPath(execPath: string): string | null {
  const marker = ".app/Contents/MacOS/";
  const index = execPath.lastIndexOf(marker);
  return index === -1 ? null : execPath.slice(0, index + ".app".length);
}

/** Args: source checkout, build worktree, tip sha, output dir, arch. Prints to the caller's log. */
export const BUILD_SCRIPT = String.raw`set -eu
src="$1"; wt="$2"; tip="$3"; out="$4"; arch="$5"
export PATH="$HOME/.local/share/vite-plus/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
echo "=== $(date) building $tip"
git -C "$src" worktree prune
if [ -e "$wt/.git" ]; then
  git -C "$wt" checkout --quiet --detach --force "$tip"
else
  mkdir -p "$(dirname "$wt")"
  git -C "$src" worktree add --detach "$wt" "$tip"
fi
cd "$wt"
lock_hash=$(git hash-object pnpm-lock.yaml)
if [ ! -d node_modules ] || [ "$(cat node_modules/.fork-selfupdate-lock 2>/dev/null || true)" != "$lock_hash" ]; then
  vp i
  echo "$lock_hash" > node_modules/.fork-selfupdate-lock
fi
# Only this app builds here, one build at a time, so a lock left by a killed build is stale.
rm -rf .desktop-build.lock
rm -rf "$out"
mkdir -p "$out"
T3CODE_DESKTOP_PLATFORM=mac T3CODE_DESKTOP_TARGET=zip T3CODE_DESKTOP_ARCH="$arch" \
  T3CODE_DESKTOP_OUTPUT_DIR="$out" vp run dist:desktop:artifact
echo "$tip" > "$out/BUILT_COMMIT"
echo "=== $(date) built $tip"
`;

/**
 * Args: app pid, zip, installed app path, backup path, log path. Waits for the app to exit,
 * swaps the bundle, reopens it; on any failure the old app comes back.
 */
export const INSTALL_SCRIPT = String.raw`pid="$1"; zip="$2"; app="$3"; backup="$4"; log="$5"
exec >>"$log" 2>&1
echo "=== $(date) installing $zip into $app after pid $pid exits"
tmp=$(mktemp -d -t t3-fork-update)
new=""
if ditto -x -k "$zip" "$tmp"; then new=$(ls -d "$tmp"/*.app 2>/dev/null | head -n 1); fi
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 600 ]; then echo "the app did not quit; leaving it alone"; rm -rf "$tmp"; exit 1; fi
  sleep 0.5
done
fail() { echo "$1; reopening the old app"; rm -rf "$tmp"; open "$app"; exit 1; }
[ -n "$new" ] || fail "no app found in $zip"
mkdir -p "$(dirname "$backup")"
rm -rf "$backup"
mv "$app" "$backup" || fail "could not move the old app aside"
if ditto "$new" "$app"; then
  rm -rf "$tmp"
  echo "installed; previous app kept at $backup"
  open "$app"
else
  echo "copy failed; restoring the previous app"
  rm -rf "$app"
  mv "$backup" "$app"
  fail "install failed"
fi
`;
