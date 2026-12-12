# Agent instructions for setting up Tsah’s T3 Code fork

Set up the fork on the machine where the user ran the prompt. Detect the platform and follow only its section. Use the public `tsah/fork` branch of [tsah/t3code](https://github.com/tsah/t3code). After cloning, read linked files relative to `docs/user/` in that checkout. No private repository is required.

## Before installing

- Check for an existing T3 installation and running work. Preserve the official app, local changes, threads and settings. Never edit or remove data under `~/.t3` or `~/Library/Application Support` by hand. Ask before quitting an app, restarting a service or using elevated privileges.
- Use `~/dev/t3code-fork`. If it already exists, verify its origin, branch and working tree. Reuse a clean fork checkout with `git pull --ff-only`. Skip clone commands on a repeat run. If anything conflicts, explain the conflict and leave the checkout intact.
- Check prerequisites and help install missing tools. The desktop build targets Apple Silicon Macs. Linux runs the server. On another platform explain the supported options and stop before installation.
- If the fork is already installed, verify it and continue to setup. Never move an app into an existing bundle. For a Mac update use **Check for fork updates** and **Restart to update** with the user's agreement.

## On a Mac

You need Apple Silicon, git (Xcode command line tools), and [Vite+](https://viteplus.dev) with its `vp` command in `~/.local/share/vite-plus/bin`, where the fork's build scripts look for it. `vp` installs the Node and pnpm versions the repository names. If the build asks for Rust, install it with rustup.

1. Clone the fork:

   ```bash
   git clone -b tsah/fork https://github.com/tsah/t3code.git ~/dev/t3code-fork
   export PATH="$HOME/.local/share/vite-plus/bin:$PATH"
   cd ~/dev/t3code-fork && vp i
   ```

2. Build the app (about 10 minutes):

   ```bash
   T3CODE_DESKTOP_PLATFORM=mac T3CODE_DESKTOP_TARGET=zip T3CODE_DESKTOP_ARCH=arm64 \
     T3CODE_DESKTOP_OUTPUT_DIR=~/dev/t3code-fork-home/first-build \
     vp run dist:desktop:artifact
   ```

3. For a first install, check the destination is absent and the output directory contains only one matching archive. Install it as **T3 Code (Fork)**. With approval, quit any running T3 Code app first. The fork uses the same data folder (`~/.t3`) as the official app, so your threads and settings carry over, and only one of them should run at a time.

   ```bash
   cd ~/dev/t3code-fork-home/first-build
   unzip -q T3-Code-*-arm64.zip
   test ! -e "/Applications/T3 Code (Fork).app" && mv "T3 Code (Beta).app" "/Applications/T3 Code (Fork).app"
   open "/Applications/T3 Code (Fork).app"
   ```

4. The app checks for new commits about every 10 minutes, builds updates in the background and offers **Restart to update**. The skill files in your checkout update separately. See [Fork self-update](./fork-self-update.md).

5. For phone notifications, see [Inbox](./inbox.md) and [Remote access](./remote-access.md). Confirm before changing network access.

To go back to the official app, quit the fork and open the official one. Your data stays.

## On a Linux server

On Linux, build and install the CLI and background service with `scripts/fork-install-cli.sh`. Run `git clone -b tsah/fork https://github.com/tsah/t3code.git ~/dev/t3code-fork`, then follow [Installing the fork on a Linux server](./fork-server-install.md). Run the script again whenever you want the latest fork.

## Configure and verify

1. Confirm a working provider. Use the app's sign-in flow if needed. Never print credentials or paste them into chat.
2. Offer [account switching](./usage-limit-takeover.md). Identify available provider instances, suggest a fallback order and explain which accounts or providers could receive the work. Enable it only after the user approves the order and scope. Preserve existing settings otherwise.
3. On Mac verify the fork launches, **Check for fork updates** responds, **⌘I** opens the Inbox and **⌘K** shows thread groups. On Linux verify `systemctl --user is-active t3code`, `t3 --version` and `t3 inbox list --open`. If using both machines, link them in **Settings → Environments** and keep the project, roles and ledger on the same host.
4. Offer the project workflow below. If you lack T3 tools, complete the local checks you can and give the user the manager brief for a fresh T3 thread. Never claim a check passed if you couldn't perform it.

## Set up the public workflow

The fork includes the [orchestration skill](../../skills/t3-project-orchestrator/SKILL.md), [three roles](../../skills/t3-project-orchestrator/references/roles.md) and a [local ledger](../../skills/t3-project-orchestrator/references/ledger.md). You need the fork, a working provider, a Git project, and Python 3.10 or later on the project host. No private repository, access token for a task tracker or extra Python package is required.

1. Open your project in T3 and send a short message to check your provider. Use the same host and OS account for the manager, orchestrators and workers. For a remote project, run the steps below on its server.
2. Check the skill in the fork checkout. The tests create their own temporary database and never contact your project or Inbox.

   ```sh
   cd ~/dev/t3code-fork
   git pull --ff-only
   python3 --version
   python3 skills/t3-project-orchestrator/scripts/test_ledger.py
   ```

3. Confirm which project to use. Reuse its existing manager if there is one. With permission, open and pin a fresh “Project manager” thread in that project if needed. Give the manager the following brief. Referencing the file directly keeps the skill scoped to the threads you choose. It installs no global commands, edits no project files and leaves other orchestration skills alone. The prompt assumes the checkout path above.

```text
Use ~/dev/t3code-fork/skills/t3-project-orchestrator/SKILL.md.
Act as this project's manager. Read the manager role and ledger guide.
Identify this T3 project and your thread. Check that you can read the
ledger for this project and have T3 thread and Inbox tools available.
Tell me what you found. Wait for my first task. Do not start workers,
schedule routines, change access or publish anything during setup.
```

If the agent cannot read the skill outside its workspace, copy the entire `skills/t3-project-orchestrator` directory to a location it can read and use that absolute path in every brief. Keep a copied skill updated when you update the fork. The Mac app builds new versions independently of your local checkout, so use `git pull --ff-only` in the fork clone to refresh the skill files.

### Try the whole flow

Only run this trial if the user requests it. Send the following brief to the manager and choose an area that exists in the project.

```text
Run a read-only trial using t3-project-orchestrator. Launch and pin
one area orchestrator and have it launch one worker. Pass each the
skill path and project ID. The orchestrator owns the trial ledger row.
Have the worker locate one entry point and a related test or example,
then report the paths to its owner. No product edits or external actions.
Have the owner record a waiting decision asking which path to explain
first and post the ledger's generated question to my T3 Inbox.
When I answer, explain the selected path, mark the task done with
evidence and report back. Keep the manager and orchestrator available.
```

1. Open **⌘K** and find the worker under its orchestrator. Ask the manager “What needs me?” Expect a waiting task with the same question as the Inbox card.
2. Open **⌘I**, press **c**, type “Explain the test first” and press **⌘Enter**. The orchestrator should receive the answer and explain the test in its thread. **⇧⌘Enter** requests a new card instead. On Linux use Ctrl in place of ⌘.
3. Ask the manager to show the completed task and its history. Expect the worker link, question, answer and outcome. If the task is still waiting, check the owning thread before retrying. An Inbox answer delivers a message. The owner must record the result.

For ordinary work, send the goal and constraints to the manager. Name an existing area to reuse its orchestrator. Specify whether the agents may start new workers, edit files or take external actions. Nothing in this setup grants merge or deployment permission.

### Check the ledger

You can ask the manager for these views in T3. For manual checks, run the commands below on the project host using the actual project ID from the manager.

```sh
helper="$HOME/dev/t3code-fork/skills/t3-project-orchestrator/scripts/ledger.py"
project="YOUR_T3_PROJECT_ID"
python3 "$helper" --project "$project" list --state waiting
python3 "$helper" --project "$project" list --all
t3 inbox list --open
```

The Inbox command lists cards on that machine across projects. The app also shows linked machines. If the ledger is empty, check the project ID, account and host. If a card is missing, ask the owner to check the posting result and whether the card was already answered, dismissed or snoozed.

### Route comments to your manager

This step is optional. The generated questions already route replies to their owner. To send comments on cards without any relevant thread to your manager, add an entry to `~/.config/t3code-fork/inbox-comments.json`. Create the directory if needed. Replace all three placeholders with your own IDs. The key is the environment that stores the card. Ask the manager for its environment ID and thread ID. Preserve existing entries. This setting applies to every project on that environment, so choose one manager or skip it on shared hosts. For a single machine the two environment IDs match.

```json
{
  "CARD_HOST_ENVIRONMENT_ID": {
    "environmentId": "MANAGER_ENVIRONMENT_ID",
    "threadId": "MANAGER_THREAD_ID"
  }
}
```

The server reads this file when you comment, including on old cards. A remote manager needs a writable link from the local server. A linked server cannot relay a comment to a third machine. Put the manager on the server that owns your remote cards. If no destination is available, the card stays open. Check the IDs, link and manager status, then retry.

## Finish

Report the installed version, checks performed, enabled options and any remaining steps. Include the manager link if available. Explain how to find the Inbox, follow a worker and ask the manager for pending decisions. Link the [overview](./fork-setup.md) and [keyboard shortcuts](../../FORK.md).
