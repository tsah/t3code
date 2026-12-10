# Fork server install (fork-only)

Build the fork from `origin/tsah/fork` on a Linux machine and install it as that machine's `t3` command and background service.

This exists only in this fork. On a Mac, the desktop app updates itself instead ([Fork self-update](./fork-self-update.md)).

## Before you start

- **Linux**, x86_64 or arm64. The script stops on anything else.
- **A clone of the fork** with an `origin` remote that has the `tsah/fork` branch. The script works from the clone it sits in; the usual place is `~/dev/t3code-fork`.
- **git**, plus **node** on `PATH` (the script reads `package.json` with it before anything else).
- **[mise](https://mise.jdx.dev)**, with Node at the version in `package.json` → `engines.node` installed (`mise install node@<version>`). The build runs under that Node. The script installs the exact pnpm from `packageManager` into it if needed.
- **Rust** (`cargo`), to build the resource monitor.
- **systemd user services with lingering**, as the [background service](./background-service.md#platform-support) needs.

## Install or update

```sh
cd ~/dev/t3code-fork
git pull --ff-only
scripts/fork-install-cli.sh
```

The script:

1. Fetches `origin/tsah/fork` and checks it out in a separate clean worktree at `~/dev/t3code-fork-home/build-worktree` (created on first run). Your own clone and its uncommitted changes are never built. Only what is pushed to `origin/tsah/fork` ships.
2. Builds the CLI archive the way upstream's release does, versioned `<server version>-fork.<UTC date and time>` (for example `0.1.2-fork.202612101430`), and smoke-tests it.
3. Unpacks it to `~/.t3/runtime/versions/<version>` (under `T3CODE_HOME` if set), the same layout as upstream's install script.
4. Runs `t3 install`, which points `~/.local/bin/t3` at the new version (or `T3CODE_INSTALL_BIN_DIR`).
5. Runs `t3 service install`, which installs or updates the background service (`t3code.service`, a systemd user unit) to the new version.

`git pull` only updates the script itself; the build always uses `origin/tsah/fork`.

Pass `--no-install` to build the archive and stop before step 3. The archive is left in `~/dev/t3code-fork-home/build-worktree/release-cli/`.

## The service restarts

Updating the service restarts it on the new version. Every agent turn running on that machine is cut off. Pick a quiet moment and resume the cut-off threads afterwards. If you run the script from a thread served by that same service, the session disconnects when the service goes down.

Check the result with `t3 --version` and `t3 service status`.

## Log

Everything the script prints is appended to `~/dev/t3code-fork-home/install-cli.log`, one `=== <time> fork-install-cli` block per run.

## No self-update on Linux

Nothing checks for new fork commits on Linux. After new commits land on `tsah/fork`, run the script again. Don't use `t3 update`: it installs releases of upstream T3 Code (pingdotgg/t3code), which would replace the fork. Older versions stay in `~/.t3/runtime/versions`.

## Paths the fork assumes

These are fixed, not settings:

| Path or name             | Used by                                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/dev/t3code-fork`      | The Mac app's self-update looks for the checkout here (override with `T3CODE_FORK_SOURCE_DIR`). The Linux script uses the clone it sits in. |
| `~/dev/t3code-fork-home` | Both: build worktree, logs (`install-cli.log` here, `selfupdate.log` on the Mac), Mac builds and backups.                                   |
| `tsah/fork`              | The branch both build. The Linux script fetches it from `origin`; the Mac app uses the local branch or `origin`'s copy, whichever is ahead. |
