# Tsah's fork of T3 Code

This is a fork of [T3 Code](https://github.com/pingdotgg/t3code) that adds tools for running many agent threads at once and managing them from the keyboard and the phone. Everything else is upstream T3 Code, merged in every day.

- **Branch:** `tsah/fork` on [github.com/tsah/t3code](https://github.com/tsah/t3code). Everyone runs this branch.
- **Set it up:** [Setting up the fork](docs/user/fork-setup.md) explains how the features work together and gives you one prompt for Mac or Linux.
- **Changes:** ask Tsah. The fork's code lives in `apps/{server,web,desktop}/src/fork/`, `packages/contracts/src/fork*.ts`, `apps/server/src/cli/fork*.ts` and small `// Fork-only` hooks in upstream files.

## Coordinate a project

[Start with a manager and run a first task](docs/user/fork-setup.md#set-up-the-public-workflow). The optional [T3 Project Orchestrator](skills/t3-project-orchestrator/SKILL.md) includes manager, orchestrator and worker roles. A local Python ledger tracks decisions and outcomes. Agents bring questions to your T3 Inbox. The workflow runs entirely from this repository.

## Features

| Feature                                           | What it does                                                                                                          | Keys and settings                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| [Inbox](#inbox)                                   | One page for everything agents need from you: decisions, merges, sign-ins, alerts. Answer from the app or your phone. | `mod+i`; `t3_inbox_*` tools; `t3 inbox` CLI          |
| [Annotate replies](#annotate-replies)             | Mark lines of a reply from the keyboard, add notes, and send them all back as one message.                            | `mod+y`                                              |
| [Thread lineage](#thread-lineage)                 | A full-screen tree of every thread on every linked machine: who started whom, and what needs you first.               | `mod+k` (the command palette moves to `mod+shift+y`) |
| [Escape stops the turn](#escape-stops-the-turn)   | `Esc` in the composer stops the running turn.                                                                         | `thread.stop`, default `Esc`                         |
| [Pinned page](#pinned-page)                       | One page you pin, such as a status page, opens in the thread's browser with one key.                                  | `mod+alt+p`; `forkPinnedPageUrl`                     |
| [Launched threads](#launched-threads)             | Threads an agent launches remember their parent, keep running when it stops, and report back when they finish.        | `t3_thread_launch`, `notifyParent`                   |
| [Usage-limit takeover](#usage-limit-takeover)     | When a thread hits a usage limit, it moves to your next account and carries on.                                       | Settings → Usage-limit takeover; `forkUsageTakeover` |
| [Queued provider switch](#queued-provider-switch) | An agent's provider switch waits for the thread's background work instead of failing.                                 | `t3_thread_configure`, `whenIdle`                    |
| [Self-update](#self-update)                       | The Mac app builds new fork commits by itself and offers Restart to update.                                           | automatic                                            |
| [Linux servers](#linux-servers)                   | Build and install the fork as a Linux machine's T3 server.                                                            | `scripts/fork-install-cli.sh`                        |

## Inbox

`mod+i` opens the Inbox: cards that agents and scripts post when only you can decide or do something. Cards sort by category (sign-ins, merges, alerts, design calls, decisions, info) and send phone notifications by urgency. Merge and design cards always read "area: task" with their risk under the title. You pick an option, comment, annotate the card, or snooze it, and your answer goes to the thread that does the work as your own message. Cards are kept, with how they closed and why you dismissed them, for `t3 inbox history`. Cards about the same thread, PR or ticket merge into one, and a card you answered or dismissed is not posted again for 7 days unless its version is new. Questions agents ask inside a thread show up there too and are answered in place. An action item card says what to do, where, and what the agent watches for to close it. Cards keep their place while you read; new ones wait behind "Show N new" (`n`). Dismissing a card tells the agent, in its next batched report, to carry on without an answer. An answer can be kept on record for its project, and agents read those with `t3_inbox_list` or `t3 inbox decisions`. Agents post with the `t3_inbox_*` tools; scripts with `t3 inbox`.

Code: `apps/web/src/fork/inbox`, `apps/server/src/fork/inbox`, `apps/server/src/cli/forkInbox.ts`. Docs: [Inbox](docs/user/inbox.md).

## Annotate replies

`mod+y` opens the last assistant reply in annotation mode. You move through it and mark lines with the keyboard only, type a note on each, and one key sends every quote and note as your next message.

Code: `apps/web/src/fork/annotate`. Docs: [Annotate replies](docs/user/annotate.md).

## Thread lineage

`mod+k` opens a full-screen tree of your threads across every linked machine: launched threads under the thread that launched them, forks and subagents under theirs; by default it builds on upstream thread groups instead of launched links, and `G` switches back. Threads that need you come first, settled ones fold away, and you open any thread from the keyboard. The fork moves the command palette to `mod+shift+y`.

Code: `apps/web/src/fork/lineage`. Docs: [Thread lineage](docs/user/lineage-view.md).

## Escape stops the turn

`Esc` in the composer stops the running turn, unless an open menu, the find bar or a held send takes that `Esc` first. Rebind or unbind `thread.stop` in Settings → Keybindings.

Code: `apps/web/src/fork/escStop`. Docs: [Escape stops the turn](docs/user/escape-stops-turn.md).

## Pinned page

`mod+alt+p` shows the page you pinned in the open thread's browser, switching to a tab that already shows it. Pin the page in the browser with **Pin this browser page** in the command palette; the pin is kept on that device. A machine can supply a default with `forkPinnedPageUrl` in its `settings.json`.

Code: `apps/web/src/fork/pinnedPage`. Docs: [Keyboard shortcuts](docs/user/keybindings.md#pinned-page).

## Launched threads

A thread started with `t3_thread_launch` is a top-level thread that remembers the thread that launched it. Unlike a subagent, it keeps running when its parent stops. Move or detach the link in the lineage view, or with `t3_thread_attach` and `t3_thread_detach`. With `notifyParent`, it messages the parent when it finishes or stops to ask you something, including its last reply. Those reports and the launched thread's own messages to its parent reach the parent together, at most once every 5 minutes, and wait while you are writing there.

Code: `apps/server/src/fork/ForkThreadLinks.ts`, `ForkParentNotify.ts`, `ForkChildBatch.ts`. Docs: [Launch parent links](docs/user/launch-parent-links.md), [Launched-thread reports](docs/user/launched-thread-reports.md).

## Usage-limit takeover

When a top-level thread stops on a provider usage limit, it switches in place to the next provider account in your chain, with the conversation handed over, and sends one message to carry on. It is off until you turn it on and list your accounts.

Code: `apps/server/src/fork/ForkUsageTakeover.ts`, `apps/web/src/fork/ForkUsageTakeoverSettings.tsx`. Docs: [Usage-limit takeover](docs/user/usage-limit-takeover.md).

## Queued provider switch

`t3_thread_configure` refuses to switch a thread's provider or model while its background agents or commands run, since the switch would end them. With `whenIdle: true` the switch is saved instead and applied once the turn and the background work are done.

Code: `apps/server/src/fork/ForkQueuedSwitch.ts`. Docs: [Queued provider switch](docs/user/queued-switch.md).

## Self-update

The Mac app (`/Applications/T3 Code (Fork).app`) checks the fork every 10 minutes, builds new commits in the background from a checkout at `~/dev/t3code-fork`, and offers **Restart to update**. It follows the fork on GitHub, so you never pull by hand.

Code: `apps/desktop/src/fork/selfUpdate`, `apps/web/src/fork/selfUpdate`. Docs: [Fork self-update](docs/user/fork-self-update.md).

## Linux servers

Linux has no self-update: `scripts/fork-install-cli.sh` builds the fork's CLI on the machine and installs it as its `t3` and background service. Run it again to update. Don't use `t3 update` on a fork server: it installs upstream's release over the fork.

On Linux the fork also works around [a Codex bug](https://github.com/openai/codex/issues/46702) that ended running commands in unrelated Codex threads together with exit code 143.

Code: `apps/server/src/fork/ForkCodexCommandShell.ts`. Docs: [Installing the fork on a Linux server](docs/user/fork-server-install.md).
