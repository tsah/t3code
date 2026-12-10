# Launch parent links (fork-only)

A thread started with `t3_thread_launch` remembers the thread that launched it, but stopping that thread never stops it.

This exists only in this fork.

## What is recorded

When an agent in one thread calls `t3_thread_launch`, the new thread gets a link to the calling thread: its launch parent.

- Only launches from a thread count. A launch from a client or script that is not a thread records nothing, and a thread is never its own parent.
- A thread has at most one launch parent. The first one recorded stays; a retried launch does not change it.
- `t3_thread_launch` returns the parent as `launchParentThreadId` (`null` when nothing was recorded).
- The link is kept apart from upstream's thread lineage (forks and subagents), so the stop cascade never follows it.

Each link has a kind:

| Kind        | Meaning                                                                                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `launched`  | An agent started the thread with `t3_thread_launch`.                                                                                                                                |
| `attached`  | A person or agent hung the thread there by hand (see below).                                                                                                                        |
| `successor` | Kept for older links: a thread that took over after its parent stopped on a usage limit. New takeovers switch in place instead ([Usage-limit takeover](./usage-limit-takeover.md)). |

## Where it shows

- **`t3_thread_list` and `t3_thread_read`** include `launchParent` (`threadId` and `kind`) on a thread that has one. It is absent otherwise.
- **The lineage view** draws every thread the client knows, from every environment, as a tree of who started whom, with each link's kind. Open it with `mod+k` (`lineage.toggle`) or **Open thread lineage** in the command palette. See [Thread lineage](./lineage-view.md).

## Changing the link

In the lineage view:

| Key           | Does                                                        |
| ------------- | ----------------------------------------------------------- |
| `m`           | Pick up the selected thread to give it a new parent         |
| `p` / `Enter` | Attach the picked-up thread under the selected one          |
| `-`           | Make the picked-up thread top level                         |
| `x`, `x`      | Make the selected thread top level (press twice to confirm) |

Agents use two MCP tools:

- `t3_thread_attach` (`childThreadId`, `parentThreadId`): shows the child under the parent, replacing its old launch parent. The new link's kind is `attached`.
- `t3_thread_detach` (`childThreadId`): removes the launch parent, making the thread top level. `detached` is `false` when it had none.

Both are display only: they change where the thread shows, not what stops what. They refuse:

- a subagent, fork or delegated thread, whose parent comes from upstream and cannot change here,
- a thread as its own parent, or a parent that already sits under the child,
- a thread that does not exist. In the lineage view, a thread can only move under a thread on its own host.

## How it differs from subagents

|                                 | `t3_thread_launch` threads                                                   | Subagents (`delegate_task`), forks     |
| ------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------- |
| Parent recorded                 | As `launchParent`                                                            | In upstream lineage (`parentThreadId`) |
| Stopping the parent stops them  | No                                                                           | Yes (subagents)                        |
| Parent can be changed           | Yes, with attach and detach                                                  | No                                     |
| Parent hears when they are done | Yes, a `[T3 child idle]` message, unless launched with `notifyParent: false` | Through their own channels             |

Only `launched` links send those reports; a thread attached by hand does not report to its new parent. See [Launched-thread reports](./launched-thread-reports.md).
