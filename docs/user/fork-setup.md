# Setting up Tsah's fork

How a teammate installs Tsah's fork of T3 Code, on a Mac (desktop app) or a Linux server. Everyone runs the same fork: the `tsah/fork` branch of [github.com/tsah/t3code](https://github.com/tsah/t3code). Its owner merges upstream T3 Code into it every day, and the installed app keeps itself up to date from it. To ask for a fork change, ask Tsah. [FORK.md](../../FORK.md) lists what the fork adds.

For the optional project workflow, install the fork first, then [set up your manager and run a first task](#set-up-the-public-workflow). Everything you need for that workflow ships in this repository.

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

There is no desktop app and no self-update on Linux: the fork's CLI and background service are built on the machine and installed by `scripts/fork-install-cli.sh`. Run `git clone -b tsah/fork https://github.com/tsah/t3code.git ~/dev/t3code-fork`, then follow [Installing the fork on a Linux server](./fork-server-install.md). Run the script again whenever you want the latest fork.

## Run your first project with the team

Start with one machine, one project and one task. The Mac app is enough. If you also use a Linux server, choose one machine to hold the project, manager and ledger. Use the fork checkout there. Connect the Mac to that machine in **Settings → Environments**. Keep the ledger in one place.

### Who does what

| Role            | Owns                                                                                                        | Example                                                                |
| --------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| You             | Goal, constraints and decisions                                                                             | “Find why the export is slow. No production changes.”                  |
| General manager | A pinned thread for priorities across areas. It routes new work and summarizes what needs you.              | Sends the investigation to the exports orchestrator.                   |
| Orchestrator    | A pinned thread for one area. It breaks work into tasks, tracks each in the ledger and reviews the results. | Asks one worker to reproduce the delay and another to check the query. |
| Worker          | One task in its own worktree. It checks the result and reports evidence to its orchestrator.                | Shows where the time goes and proposes a fix.                          |

Start in the manager when you are unsure who owns a task. Go straight to the orchestrator for work in a known area. Open **⌘K** to find the group and press **Enter** on its heading to open the lead thread. Launched workers continue when you stop the parent. To halt the work, stop the workers too.

### Follow a task from the ledger to the Inbox

The **ledger** is a local task record for your project. It lives on the project host in a SQLite file at `~/.local/state/t3-project-orchestrator/tasks.sqlite3`. The **[Inbox](./inbox.md)** is where you read reports and make decisions in T3. You can have ten active tasks and an empty Inbox. The manager reads the ledger to give you a summary, so you can work entirely in the app.

Ask your manager “Group open work by orchestrator. Show what needs my decision first, with the recommendation and a link to the relevant thread. Then show what changed since yesterday.”

Imagine you asked the team to speed up an export.

| When                                              | What the owner records in the ledger                                                                          | What you see in T3                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| The exports orchestrator starts the investigation | One `active` row with the orchestrator as owner and a link to the worker.                                     | The worker appears under the orchestrator in **⌘K**.                                                               |
| The worker finds a trade-off                      | The owner marks the row `waiting` and records the question and recommendation. The orchestrator posts a card. | **⌘I** shows “May exports be up to 60 seconds old?” with the measured benefit and a recommendation.                |
| You reply “Keep exports live”                     | The orchestrator records the answer and moves the row back to `active`.                                       | The card closes. The worker investigates a faster query.                                                           |
| The fix passes review and checks                  | The owner records the PR and risks, then uses `waiting` if approval is needed.                                | If your approval is needed, a new card asks whether to merge. Your earlier design choice gave no merge permission. |
| The PR merges                                     | The owner marks the row `done` with the outcome.                                                              | The result appears in the manager's next summary.                                                                  |

**Closing a card and finishing a task are separate actions.** Agents maintain the ledger and post cards separately. A comment without a choice closes the card and asks for a reply. Dismissing sends no instruction to the owner. Snoozing only hides the card until later. To pause the task itself, tell the owner to put it on hold.

If the ledger says a decision is waiting and you cannot find the card, check **Snoozed** and the linked machine's connection. Ask the manager to reconcile the row with the owner and check the previous card's answer before posting another one.

### Set up the public workflow

The fork includes the [orchestration skill](../../skills/t3-project-orchestrator/SKILL.md), [three roles](../../skills/t3-project-orchestrator/references/roles.md) and a [local ledger](../../skills/t3-project-orchestrator/references/ledger.md). You need the fork, a working provider, a Git project, and Python 3.10 or later on the project host. No private repository, access token for a task tracker or extra Python package is required.

1. Open your project in T3 and send a short message to check your provider. Use the same host and OS account for the manager, orchestrators and workers. For a remote project, run the steps below on its server.
2. Check the skill in the fork checkout. The tests create their own temporary database and never contact your project or Inbox.

   ```sh
   cd ~/dev/t3code-fork
   git pull --ff-only
   python3 --version
   python3 skills/t3-project-orchestrator/scripts/test_ledger.py
   ```

3. Open a fresh thread in your **product project**, name it “Project manager” and pin it. Paste the prompt below. Referencing the file directly keeps the skill scoped to the threads you choose. It installs no global commands, edits no project files and leaves other orchestration skills alone. The prompt assumes the checkout path above.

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

Send this to the manager. Choose an area that exists in your project.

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

## After setup

- [FORK.md](../../FORK.md): every fork feature, its keys and settings.
- Fork changes: ask Tsah rather than committing to `tsah/fork`. A local commit on your clone's `tsah/fork` makes your app build your branch instead of the fork's until the fork catches up.
