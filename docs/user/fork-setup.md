# What this fork adds to T3 Code

Give a project a goal, follow the work across threads, and answer decisions in one Inbox. You can use the Inbox and account switching in your existing threads, or set up a manager to coordinate a larger project.

## Features

- **[Inbox](./inbox.md)** collects decisions, sign-in requests and reports from your local and linked machines. Open it with **⌘I**. Choose an option, comment on any card, or snooze it. You can follow the reply in the thread or ask for a new card.
- **[Account switching](./usage-limit-takeover.md)** keeps a thread going when a provider hits a usage limit. You choose the fallback order across accounts and providers. Switching is off by default and can be enabled for one thread or the whole environment.
- **[Personas](../../skills/t3-project-orchestrator/references/roles.md)** give threads distinct jobs. A pinned **manager** keeps track of priorities. An **orchestrator** owns one area, breaks work into tasks and checks results. A **worker** handles one task and brings back evidence.
- **[Orchestration](../../skills/t3-project-orchestrator/SKILL.md)** connects those roles. A local **ledger** records who owns each task, what’s waiting on you and how it ended. Open **⌘K** to see related threads. Launched workers keep running when their parent stops.

## Run your first project with the team

Imagine asking your manager, “Find out why exports are slow. Leave production alone.”

```mermaid
flowchart TD
  You -->|Goal| Manager
  Manager -->|Route to exports| Orchestrator
  Orchestrator -->|Investigate| Worker
  Worker -->|Evidence| Orchestrator
  Orchestrator -->|Record progress| Ledger
  Orchestrator -->|Decision needed| Inbox
  Inbox -->|Your answer| Orchestrator
```

### Follow a task from the ledger to the Inbox

The worker finds that caching would speed up exports, but the figures could be a minute old. The orchestrator records the trade-off in the ledger and sends you an Inbox card asking whether that delay is acceptable.

You reply “Keep the figures live.” The card closes. The orchestrator records your decision, asks the worker to investigate the query instead, and checks the result. Ask the manager “What changed today?” for a summary across all areas.

The **ledger** tracks the whole task. The **Inbox** brings you the parts that need your attention. You can have ten tasks in progress and an empty Inbox.

## Set up the public workflow

Paste this one line into Claude Code, Codex or another coding agent on the machine you want to set up.

```text
Set up this T3 Code fork for me by following https://raw.githubusercontent.com/tsah/t3code/refs/heads/tsah/fork/docs/user/fork-agent-setup.md
```

The agent checks your machine, installs or verifies the fork, and offers account switching and a first project. The desktop app runs on Apple Silicon Macs. Linux runs the server. The optional project workflow needs Python 3.10 or later and comes with the fork.

**Already using T3 Code?** The fork shares your existing threads and settings. Run only one desktop app at a time.

[Read the setup instructions](./fork-agent-setup.md) · [Try a read-only project](./fork-agent-setup.md#try-the-whole-flow) · [See all features and shortcuts](../../FORK.md)
