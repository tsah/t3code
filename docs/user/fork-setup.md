# Setting up Tsah's fork

How a teammate installs Tsah's fork of T3 Code, on a Mac (desktop app) or a Linux server. Everyone runs the same fork: the `tsah/fork` branch of [github.com/tsah/t3code](https://github.com/tsah/t3code). Its owner merges upstream T3 Code into it every day, and the installed app keeps itself up to date from it. To ask for a fork change, ask Tsah. [FORK.md](../../FORK.md) lists what the fork adds.

The quickest route is to give your coding agent one of the prompts below. The manual steps after them are the same thing, by hand.

## Prompt: set up the fork on my Mac

Paste this into Claude Code or Codex on the Mac:

```text
Set up Tsah's fork of T3 Code on this Mac, following
https://github.com/tsah/t3code/blob/tsah/fork/docs/user/fork-setup.md ("On a Mac").

Rules:
- Do not delete or change anything under ~/.t3 or ~/Library/Application Support,
  and do not remove an installed T3 Code app. The fork uses the same data as the
  official app, so my threads and settings carry over.
- Ask me before quitting a running T3 Code app.
- Clone to ~/dev/t3code-fork exactly; the app's self-update looks there.

Steps:
1. Check the prerequisites in the guide and install what is missing (ask me first
   for anything that needs sudo).
2. Clone, build and install the app as the guide says.
3. Set up usage-limit account switching: list the provider accounts I have
   (Claude Code homes such as ~/.claude and any ~/.claude-* folders I use with
   CLAUDE_CONFIG_DIR, and Codex), show me the order you suggest, and after I agree
   add them as provider instances and turn takeover on, per
   docs/user/usage-limit-takeover.md.
4. Tell me the fork's keys (lineage view, annotate, Inbox, Escape to stop) from FORK.md.
5. Check each feature works and report in short bullets: the app opens on the
   fork build; "Check for fork updates" in the command palette answers; the
   lineage view and the Inbox open; annotate mode opens on a reply.
```

## Prompt: set up the fork as a server on Linux

Paste this into your coding agent on the Linux machine:

```text
Install Tsah's fork of T3 Code as this machine's T3 server, following
https://github.com/tsah/t3code/blob/tsah/fork/docs/user/fork-setup.md ("On a Linux server")
and docs/user/fork-server-install.md.

Rules:
- Do not delete or change anything under ~/.t3 by hand. Threads and settings carry over.
- Installing restarts the T3 service, which stops agent turns running on this
  machine. Check with me before you run the install script.
- Clone to ~/dev/t3code-fork exactly; the install script looks there.

Then: set up usage-limit account switching as in docs/user/usage-limit-takeover.md
(show me the account order first), and report in short bullets: the installed
version, `systemctl --user status t3code.service`, and `t3 inbox list` working.
To update later, the same script runs again after the fork moves.
```

## On a Mac

**Prerequisites:** Apple Silicon, git (Xcode command line tools), and [Vite+](https://viteplus.dev) with its `vp` command in `~/.local/share/vite-plus/bin`, where the fork's build scripts look for it. `vp` installs the Node and pnpm versions the repository names. If the build asks for Rust, install it with rustup.

1. Clone the fork:

   ```bash
   git clone -b tsah/fork https://github.com/tsah/t3code.git ~/dev/t3code-fork
   cd ~/dev/t3code-fork && vp i
   ```

2. Build the app (about 10 minutes):

   ```bash
   T3CODE_DESKTOP_PLATFORM=mac T3CODE_DESKTOP_TARGET=zip T3CODE_DESKTOP_ARCH=arm64 \
     T3CODE_DESKTOP_OUTPUT_DIR=~/dev/t3code-fork-home/first-build \
     vp run dist:desktop:artifact
   ```

3. Install it as **T3 Code (Fork)**. Quit any running T3 Code app first: the fork uses the same data folder (`~/.t3`) as the official app, so your threads and settings carry over, and only one of them should run at a time.

   ```bash
   cd ~/dev/t3code-fork-home/first-build
   unzip -q T3-Code-*-arm64.zip
   mv "T3 Code (Beta).app" "/Applications/T3 Code (Fork).app"
   open "/Applications/T3 Code (Fork).app"
   ```

4. From now on the app updates itself: within about 10 minutes of a new commit on the fork it builds it in the background and offers **Restart to update**. You never pull by hand. See [Fork self-update](./fork-self-update.md).

5. Turn on what you want:
   - **Usage-limit account switching**: off until you set it up. See [Usage-limit takeover](./usage-limit-takeover.md).
   - **Inbox on your phone**: serve T3 over https on your tailnet, then turn on notifications from the Inbox page on the phone. See [Inbox](./inbox.md) and [Remote access](./remote-access.md).

To go back to the official app, quit the fork and open the official one. Your data stays.

## On a Linux server

There is no desktop app and no self-update on Linux: the fork's CLI and background service are built on the machine and installed by `scripts/fork-install-cli.sh`. Clone to `~/dev/t3code-fork`, then follow [Installing the fork on a Linux server](./fork-server-install.md). Run the script again whenever you want the latest fork.

## After setup

- [FORK.md](../../FORK.md): every fork feature, its keys and settings.
- Fork changes: ask Tsah rather than committing to `tsah/fork`. A local commit on your clone's `tsah/fork` makes your app build your branch instead of the fork's until the fork catches up.
