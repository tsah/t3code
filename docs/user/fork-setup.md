# Setting up Tsah's fork

How a teammate installs Tsah's fork of T3 Code, on a Mac (desktop app) or a Linux server. Everyone runs the same fork: the `tsah/fork` branch of [github.com/tsah/t3code](https://github.com/tsah/t3code). Its owner merges upstream T3 Code into it every day, and the installed app keeps itself up to date from it. To ask for a fork change, ask Tsah. [FORK.md](../../FORK.md) lists what the fork adds.

For the team workflow, install the app first, then [set up your manager and run a first task](#run-your-first-project-with-the-team).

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

Start with one machine, one project and one task. The Mac app is enough. If you also use a Linux server, choose one machine to hold the project, manager and ledger. Install the team tools there. Connect the Mac to that machine in **Settings → Environments**. Keep the ledger in one place.

### Who does what

| Role            | Owns                                                                                                                 | Example                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| You             | Goal, constraints and decisions                                                                                      | “Find why the export is slow. No production changes.”                  |
| General manager | A pinned thread for priorities across projects and areas. It routes new work and summarizes what needs you.          | Sends the investigation to the exports orchestrator.                   |
| Orchestrator    | A pinned thread for one area. It breaks work into tasks, tracks each in the ledger and reviews the results.          | Asks one worker to reproduce the delay and another to check the query. |
| Worker          | One task in its own worktree. It records evidence, reports to the orchestrator and answers questions about its work. | Shows where the time goes and proposes a fix.                          |

Start in the manager when you are unsure who owns a task. Go straight to the orchestrator for work in a known area. Open **⌘K** to find the group and press **Enter** on its heading to open the lead thread. Launched workers continue when you stop the parent. To halt the work, stop the workers too.

### Follow a task from the ledger to the Inbox

The **ledger** is the team's local task record for your workspace. It lives on the project host in a SQLite file (`ledger.db` in your team config). The **[Inbox](./inbox.md)** is where you read reports and make decisions in T3. You can have ten active tasks and an empty Inbox. The manager reads the ledger to give you a summary, so you can work entirely in the app.

Ask your manager “Group open work by orchestrator. Show what needs my decision first, with the recommendation and a link to the relevant thread. Then show what changed since yesterday.”

Imagine you asked the team to speed up an export.

| When                                              | What the owner records in the ledger                                                                                           | What you see in T3                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| The exports orchestrator starts the investigation | One `active` row with the orchestrator as owner and a link to the worker.                                                      | The worker appears under the orchestrator in **⌘K**.                                                               |
| The worker finds a trade-off                      | The owner marks the row `waiting-user` and records the question and recommendation. The thread with the evidence posts a card. | **⌘I** shows “May exports be up to 60 seconds old?” with the measured benefit and options.                         |
| You choose “Keep exports live”                    | The answering thread receives your choice, reports it to the owner and the owner moves the row back to `active`.               | The card closes. The worker investigates a faster query.                                                           |
| The fix passes review and checks                  | The owner records the PR, risks and `ready-for-merge`.                                                                         | If your approval is needed, a new card asks whether to merge. Your earlier design choice gave no merge permission. |
| The PR merges                                     | The owner marks the row `done` with the outcome.                                                                               | The result appears in the manager's next summary.                                                                  |

**Closing a card and finishing a task are separate actions.** Agents maintain the ledger and post cards separately. A comment without a choice closes the card and asks for a reply. Dismissing sends no instruction to the owner. Snoozing only hides the card until later. To pause the task itself, tell the owner to put it on hold.

If the ledger says a decision is waiting and you cannot find the card, check **Snoozed** and the linked machine's connection. Ask the manager to reconcile the row with the owner and check the previous card's answer before posting another one.

#### Check the setup

Ask your agent to run these read-only checks on the project host. The owner should be able to trace the same task from the row to its worker and the card. Other cards such as reports can exist independently.

```sh
ledger threads
ledger list --needs-user
ledger list --done-since 24h
t3 inbox list --open
ledger-stale-ping --dry-run
```

For a decision, the owner records the question and recommendation first. The poster uses a stable key such as `ledger-42` for row 42 and sets `answerTo` to the thread that will act. That thread processes the reply and tells the owner what changed. The hourly stale check wakes owners to review neglected rows. It never approves work for you.

### Install the team tools

The fork supplies threads and the Inbox. The private [team skills](https://github.com/Legacy-AI-Ltd/t3-team-skills) supply the manager instructions, workshop tools and ledger. You need repository access, GitHub SSH access, Python 3.11+, Git, an authenticated GitHub CLI and the fork's `t3` command. On Mac, use **Settings → About → t3 command → Add to PATH** and reopen the terminal if needed.

1. Open your product repository as a T3 project. Sign in to at least one provider and send a short message. Use a dedicated parent directory for the product clone because the installer places shared instructions above it.
2. On the machine running that project, run the following. Keep `~/.local/bin` on your shell PATH.

   ```sh
   git clone git@github.com:Legacy-AI-Ltd/t3-team-skills.git ~/dev/t3-team-skills
   cd ~/dev/t3-team-skills
   mkdir -p ~/.config/t3-team-skills
   cp -n config.example.toml ~/.config/t3-team-skills/config.toml
   gh auth status
   t3 inbox list
   ```

3. Edit `~/.config/t3-team-skills/config.toml`. Replace the examples with your GitHub login, timezone, repository, default branch, ticket prefix, project name, product clone path, worktrees directory and available provider IDs. Ask an agent in that project to read the environment ID with `t3_environment_links` and confirm the project with `t3_project_list`. Set `t3.environment_id` to the project host. Leave `t3.manager_thread` empty until the manager exists. Keep secrets out of the file.
4. Ensure your harness's skills directory exists (`~/.agents/skills` for Codex or `~/.claude/skills` for Claude). Review existing links first. The installer replaces matching symlinks and skips regular files. From the team skills clone run `t3-workshops/install`, then `ledger threads` and `t3-fleet`. An empty ledger is normal. Start a fresh T3 thread so it sees the skills.
5. Read the [manager instructions](https://github.com/Legacy-AI-Ltd/t3-team-skills/blob/main/personas/general-manager/AGENTS.md). Put your boundaries in `~/.config/t3-team-skills/manager-orders.md`, including which repositories the manager may change and when it may merge. The [persona setup](https://github.com/Legacy-AI-Ltd/t3-team-skills/blob/main/personas/README.md) uses full access and scheduled routines. Review those permissions and schedules before enabling them.

Paste this in the product project after reviewing the setup.

```text
Use ~/dev/t3-team-skills/personas/README.md and my local team config.
Start and pin my general manager, or reuse it if it already exists.
Save its ID in t3.manager_thread. Configure the Inbox fallback below
on each machine that owns cards. Show me the proposed routine schedule
before enabling it. Check the manager can read the ledger and tell me
where to send my first task. Do not push, merge or deploy anything.
```

### Route comments to your manager

On each server that owns cards, including the Mac's local server, add an entry to `~/.config/t3code-fork/inbox-comments.json`. Create the directory if needed. Replace all three placeholders with your own IDs. The key is the environment that stores the card. The destination comes from `t3.environment_id` and `t3.manager_thread` in your team config. For a single machine the two environment IDs match.

```json
{
  "CARD_HOST_ENVIRONMENT_ID": {
    "environmentId": "MANAGER_ENVIRONMENT_ID",
    "threadId": "MANAGER_THREAD_ID"
  }
}
```

The server reads this file when you comment, including on old cards. A remote manager needs a writable link from the local server. A linked server cannot relay a comment to a third machine. Put the manager on the server that owns your remote cards. If no destination is available, the card stays open. Check the IDs, link and manager status, then retry.

### Try the whole flow

Send this to your manager, replacing “exports” with an area of your project.

```text
Create or reuse a pinned exports orchestrator using t3-workshops.
Record it in my manager orders. Ask it to track one read-only task
in the ledger and launch one worker in a new worktree to find the
export entry point and one relevant test. Have the worker post an
Inbox info card with the paths and answer my follow-up there.
Keep the worker available until I explicitly finish the trial. No edits,
pushes, merges or deployments.
```

1. Check **⌘K** for the orchestrator and worker. Ask the manager “What is in progress and what needs me?” Ask it to show the trial row, owner and worker link. The row should be active even though the worker posted an info card.
2. Open **⌘I**. On the worker's card, press **c**, type “How do I run that test?” and press **⌘Enter**. The receiving thread opens. To stay in the Inbox and ask for another card instead, use **⇧⌘Enter**. Use Ctrl in place of ⌘ on Linux.
3. For real decisions the thread with the evidence posts options and a recommendation. Pick a number and press **Enter** to submit. A comment without a choice asks a question. Either closes the card. **Got it**, **Read** and **Dismiss** acknowledge without messaging anyone. Use **z** to snooze for later.
4. Ask the orchestrator to finish the trial, close the ledger row and settle the worker. Ask the manager to confirm the trial appears in the last day’s completed work. Keep the orchestrator and manager for the next task. When ready, follow the [team README](https://github.com/Legacy-AI-Ltd/t3-team-skills#install) to schedule the hourly stale-task check.

## After setup

- [FORK.md](../../FORK.md): every fork feature, its keys and settings.
- Fork changes: ask Tsah rather than committing to `tsah/fork`. A local commit on your clone's `tsah/fork` makes your app build your branch instead of the fork's until the fork catches up.
