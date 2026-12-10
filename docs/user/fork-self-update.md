# Fork self-update

The locally built fork app (`/Applications/T3 Code (Fork).app`) keeps itself up to date from your source checkout. When `tsah/fork` gets new commits, the app builds them in the background and offers **Restart to update**.

## How it works

- The app compares the commit it was built from with the tip of the `tsah/fork` branch in `~/dev/t3code-fork` (or `HEAD` if that branch does not exist). It checks at startup and every 10 minutes. Set `T3CODE_FORK_SOURCE_DIR` to use another checkout.
- Each check first fetches `tsah/fork` from `origin`. When `origin`'s copy is ahead of your local branch, that is what gets built, so a checkout that only follows the fork updates without you pulling. Your local branch wins when it has commits `origin` lacks. Offline, the last fetched copy counts.
- It only offers an update when the branch moved forward from the running build. A checkout that went back or to another line of work offers nothing.
- Builds run from a separate clean checkout at `~/dev/t3code-fork-home/build-worktree`, at low priority. Uncommitted changes in your own checkout are never built and never touched. Only committed work on `tsah/fork` ships.
- The build log is `~/dev/t3code-fork-home/selfupdate.log`. Finished builds go to `~/dev/t3code-fork-home/selfupdate-build`, so a build finished before a restart is still offered after it.

## Installing

When a build finishes, the sidebar update button switches to restart, and a notice appears. Install with the update button or **Restart to install fork update** in the command palette. The app quits, swaps in the new build, and opens again. The previous app is kept at `~/dev/t3code-fork-home/backups/T3 Code (Fork)-previous.app`; if the swap fails, the previous app is put back and reopened.

To check right away, run **Check for fork updates** from the command palette (or **Check for Updates…** in the app menu).

## Building by hand

To stop automatic builds, create an empty file `~/dev/t3code-fork-home/selfupdate-manual-build`. The update button then offers the update, and clicking it starts the build.

A failed build shows a notice with the log path. The same commit is not rebuilt on its own; click the update button to retry, or commit a fix.

## When it is off

Self-update is off in development runs, in builds with an update feed (official releases), on other platforms, and when the source checkout is missing or is not a Git repository.
