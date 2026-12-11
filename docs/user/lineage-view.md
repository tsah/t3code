# Thread lineage (fork-only)

A full-screen tree of every thread the app knows, from every connected machine, showing which thread started which and what each one is doing. It exists only in this fork.

## Open it

- `mod+k` (`lineage.toggle`, **Lineage: Toggle** in **Settings → Keybindings**). Press it again to close. It does nothing while a terminal has focus.
- **Open thread lineage** in the command palette (search "lineage", "tree" or "subagents").

In this fork `mod+k` opens the lineage view, so the command palette moved to `mod+shift+y` (`commandPalette.toggle`).

The view opens with the cursor on the thread you are in, and with the filter field focused so you can type at once.

## Groups mode (default)

The view builds the tree from upstream [thread groups](thread-sidebar.md#thread-groups-beta) (Settings → Labs → Thread groups). The header shows **Groups** or **Links**; `G` (shift+g) switches between groups mode and links mode below. This device remembers the choice.

- Each group is one top-level heading with its name and how many threads it holds. Its threads are listed under it in the sidebar's group order: the group's first thread first, with a `lead` badge, and newer threads below.
- A group can hold threads from several machines. Its threads are matched by group across every connected machine, and rows show their host when more than one machine is involved.
- Fork, subagent and delegated threads still sit under the thread they came from, inside or outside a group. Threads with no group are top-level rows as before.
- No `launched`, `successor` or `attached` badges: groups mode ignores those links.
- A heading ranks, pins and folds like a top-level thread: by its most pressing thread. `Enter` on a heading opens the lead thread, even when the group is folded. Use `h` to fold and `l` to unfold. The filter matches group names too.
- `m` picks up a thread; `p` or `Enter` on another thread or a heading adds it to that group. A thread with no group gets a new group named after it, and both join. `-` while moving, or `x` twice, takes the thread out of its group. Both machines need Thread groups on.

## Links mode

The tree as it was before groups mode: fork links and upstream lineage. Everything below describes this mode, except where groups mode says otherwise above.

## What the tree shows

A thread sits under the thread it came from. The badge next to its title says how:

| Badge       | Meaning                                                                                                                                      |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `fork`      | Forked from the parent.                                                                                                                      |
| `subagent`  | A subagent the parent started.                                                                                                               |
| `delegated` | The parent delegated work to it. This link can cross to another machine.                                                                     |
| `launched`  | An agent in the parent started it with `t3_thread_launch`.                                                                                   |
| `successor` | It took over after the parent stopped on a usage limit. Only older threads have it: a usage-limit takeover now continues in the same thread. |
| `attached`  | Someone hung it there by hand (`m` below, or an agent with `t3_thread_attach`).                                                              |

- A thread has one parent. When several records name one, fork and subagent links win over delegation, which wins over `launched`, `successor` and `attached`.
- `launched`, `successor` and `attached` are for display only: stopping the parent never stops these threads. Fork, subagent and delegated links come from upstream T3 Code and decide what stopping a thread stops.
- Threads from every linked machine appear in one tree. When they come from more than one machine, each row shows its host name.
- Links other than delegation stay within one machine. A machine running upstream T3 Code shows its threads but no `launched` or `attached` links.

Each row shows, left to right: a fold arrow when it has children, its status, the link badge, the title, a pin icon if pinned, the host (when there are several), the provider and model, and when it last changed. The header counts how many threads need you and how many are running.

### Order

- Pinned threads, and trees holding a pinned thread, come first, in the sidebar's pin order.
- The rest are ranked by attention (the default): a tree ranks by its most pressing thread, so a quiet parent whose child needs you moves up with it. Ties go to the most recent activity.
- `s` switches to **recent**: trees by their newest activity, children in the order they started.

### Folding

- Top-level and settled threads with children start folded, except the ones above the thread you are in. The thread you are in starts folded too.
- At each level, settled threads fold into one **N settled** row after the rest. Open it to see them.
- A folded row shows a small extra status icon when something under it is more pressing than the row itself ("Below: Needs input").
- Folds you open or close by hand stay that way while the view is open.

### Archived threads

Archived threads are hidden. The children of a hidden thread move up under its nearest shown ancestor. `a` shows them. A filter always searches archived threads too.

## Status

Listed from most to least pressing, the order attention ranking uses.

| Status                                                     | Means                                                                   |
| ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| Needs approval / Needs input / Guest request               | The agent or a guest is waiting on you.                                 |
| Failed / Usage limit                                       | A failed run you have not seen, or a provider usage limit.              |
| Running                                                    | A turn is running.                                                      |
| Waiting on thread / Waiting on subagents / Background work | Running, but held by another thread, its subagents, or background work. |
| Finished                                                   | Done and not yet read.                                                  |
| Idle / Stopped                                             | Done and read; Stopped when the last run was interrupted.               |
| Host offline                                               | Its machine is not connected, so its state is unknown.                  |
| Snoozed                                                    | Snoozed in the sidebar.                                                 |
| Settled                                                    | Settled in the sidebar.                                                 |
| Archived                                                   | Archived (shown only with `a` or a filter).                             |

Statuses that need you, failures and Finished are bold and coloured; Host offline, Snoozed, Settled and Archived are dimmed. A request for approval, input or a guest shows even on a snoozed thread.

## Keys in the tree

`Tab` moves from the filter to the tree.

| Key            | Does                                                                        |
| -------------- | --------------------------------------------------------------------------- |
| `j` / `k`, ↓/↑ | Next / previous row                                                         |
| `Home` / `End` | First / last row                                                            |
| `h`, ←         | Fold the row; on a folded or childless row, go to the row that holds it     |
| `l`, →         | Unfold the row; on an open row, go to its first child                       |
| `Enter`        | Open the thread and close the view. On a **settled** row, fold or unfold it |
| `/`            | Go to the filter                                                            |
| `s`            | Sort by attention / by recent                                               |
| `G`            | Switch between groups mode and links mode                                   |
| `a`            | Show / hide archived threads                                                |
| `m`            | Pick up the thread to give it a new parent (press again to put it down)     |
| `p` or `Enter` | While moving: hang it under the row you are on                              |
| `-`            | While moving: make it top level                                             |
| `x`            | Make the thread top level (press `x` twice)                                 |
| `Esc`          | Cancel a move or clear a message; otherwise close the view                  |

Clicking a row opens the thread. Clicking its arrow, or a settled row, folds it.

### Moving threads

Only `launched`, `successor` and `attached` links move. A fork, subagent or delegated thread keeps its parent, because that parent decides what stopping a thread stops. A thread can only move under a thread on its own machine, and never under itself or one of its own children. The view says why when it refuses. A moved thread gets an `attached` link.

## Keys in the filter

The filter matches thread titles and host names. Matching threads show with their ancestors, all unfolded, and settled threads are not grouped.

| Key     | Does                                                               |
| ------- | ------------------------------------------------------------------ |
| ↓ / ↑   | Next / previous row                                                |
| `Enter` | Open the selected thread                                           |
| ← / →   | Fold / unfold, only when the filter is empty (else move the caret) |
| `Tab`   | Go to the tree keys                                                |
| `Esc`   | Clear the filter and go to the tree; with nothing typed, close     |
