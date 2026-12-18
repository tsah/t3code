# Inbox (fork-only)

One page that lists everything agents and scripts are waiting on you for: decisions, questions, sign-ins and notes. Open it with `mod+i` (`inbox.open`; press it again to go back), the **Inbox** button in the sidebar, or `/inbox`.

- Each machine keeps its own cards. The machine serving the page also shows the cards of every linked machine running the fork.
- Answering a card sends `[T3 Inbox] <title>: <option>` (plus your comment) to the card's thread as **your** message. A fallback to a manager on another machine goes through the linked agent messaging service. For non-login cards, when that thread did not post the card itself (a manager posted it for a worker), the message also carries what the card said: area, task, risk, its text, options and links.
- Settling, archiving or deleting a thread dismisses its open cards: cards it posted, cards whose answer goes to it, and cards that name it with `--about-thread`. Nothing is sent to the thread. Only threads on the card's own machine count; a thread from another machine never dismisses a card.
- Open cards are listed by what waits on you: reports, sign-ins and alerts; then cards whose agent is stopped until you answer; then cards that hold up other work; then cards nothing waits on; then notes.
- Within each of those, cards of one topic stay together, and the topic that has waited longest comes first. Inside a topic the oldest card comes first. The topic is the manager thread the posting thread was launched under. [Your configured manager](./fork-agent-setup.md#route-comments-to-your-manager) does not count, so the threads it launched are each their own topic. A card outside any such thread goes by its area.
- A question an agent asked inside a thread comes up right after reports, sign-ins and alerts: pick with `1`–`9` or write your own answer, then `Enter`. The answer goes straight back to the waiting agent. A question with attachments, and one a subagent asked, is answered in its thread. Threads on linked machines show here only when this app is connected to that machine.
- The order holds still while you read. Cards that arrive meanwhile wait behind **Show N new** (`n`); they come up by themselves once everything shown is done.

## Diagrams and code on cards

Lead with the result or decision. Prefer a small Mermaid graph when the reader needs to follow a flow, a dependency or a change of state. For a code change, show the few relevant lines in a language-tagged fence. Keep secrets and sign-in codes out of examples. Plain text works for a simple acknowledgment.

The card body uses the same Markdown viewer as a thread. Click a diagram to expand it or choose **Show code** to inspect its source. Code blocks have a copy button. Send the Markdown directly in the body of `t3_inbox_post` or `t3_inbox_update`. With the CLI, `--body -` reads it from standard input.

````markdown
A cached result skips the database lookup.

```mermaid
flowchart LR
  Request --> Cache
  Cache -->|Hit| Result
  Cache -->|Miss| Database --> Result
```

```ts
const result = cache.get(key) ?? (await database.lookup(key));
```
````

An image from a private GitHub repository shows when the card also links a pull request of that repository. The machine holding the card loads it with its own GitHub sign-in, so it works from your other machines too, over a full-access link. PNG, JPEG, GIF and WebP up to 4 MB.

## Where the reply comes

A comment asks the agent something, so you choose where it answers. **Reply in the thread** (`Enter`, or `⌘/Ctrl+Enter` in the comment box) opens the thread and tells the agent you will read its answer there and it should post no new card. **Reply on a card** (`Shift+Enter`) keeps you in the Inbox and tells the agent you are not following the thread: it should do what the comment asks, then post the result on a new card with the same `dedupeKey`. The message says which, and the card's `resolution.replyIn` records it (`thread`, `card`, or null for an answer without a comment), as `t3 inbox get --json` and `t3 inbox list --json` show. Every open card accepts a comment without a choice, including reports, sign-ins and info cards. Press `c` to write one. Comments go to the first active thread among the answer thread, the source and the threads the card is about. If none is available, they go to [your configured manager](./fork-agent-setup.md#route-comments-to-your-manager). Without a destination the card stays open. The app opens the actual recipient when you choose a thread reply. A failed send leaves your draft and card open. Got it and Read send nothing. Dismissing a decision, question or sign-in tells its thread to stop waiting, see [Dismissing](#dismissing).

## Report cards

A report card is a status report for you to read first, such as an orchestrator's morning report on its epics and tasks. Post it as `kind info` with `category report`. It sorts above every other card, notifies once when posted, and has a **Read** button (`d`) that closes it. Posting a report again under the same `dedupeKey` (for example `morning-<orchestrator>`) closes the old card and posts the new one, which notifies again.

## Action items

An action item is work only you can do: a deploy, a click in a console, a sign-in somewhere. It says where to do it and what the agent watches to see it done. Answer **Done** (`1`), or **Can't do it…** (`2`) and say why. When the agent sees the work done first, it closes the card itself.

Agents post one with `todo: {where, watching}` on a `decision` card; scripts with `t3 inbox post --kind decision --todo --where <place> --watching <check>`. The answers are fixed, so `--option` is refused.

## Decisions on record

Tick **Keep this answer on record for the project** (`r`) before sending an answer that should hold for later work. Any thread in the same project can then read it, and agents are told to check the record before asking something it may settle. The option the agent recommends is marked **(recommended)**.

Untick it on the card under **Closed today** to take it off the record. `t3 inbox decisions` lists the last 50, newest first; agents use `t3_inbox_list` with `decisions: true`.

## Merge and design cards

Merge and design cards always read the same way, so you can tell what they are about without remembering PR or ticket numbers:

- The title is "area: task". The area is the epic or part of the product in plain words, such as "Admin LLM error logs". The task is the change, also in plain words.
- Right under the title, a row of chips shows the risk: change risk and design risk (low, medium or high), and whether you already accepted the design. Merge cards always have it; design cards may.
- Then the free text, the buttons and the links as usual. PR and ticket numbers go in the links: a card whose area or task names one ("#1234", "PR 1234", "TWE-1234") is refused.

Posters give `area`, `task` and `risk` instead of a title (`--area`, `--task`, `--risk-change`, `--risk-design`, `--design-accepted yes|no` in `t3 inbox`). Cards posted before this keep their old title until their poster rewrites them.

## Keys

| Key                 | Does                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| `j` / `k`, ↓/↑      | Scroll the card                                                                                       |
| Page Up / Page Down | Scroll up or down one page                                                                            |
| Ctrl+U / Ctrl+D     | Scroll up or down half a page                                                                         |
| Space / Shift+Space | Scroll the card a page                                                                                |
| `h` / `l`, ←/→      | Previous / next card                                                                                  |
| `1`–`9`             | Pick an option                                                                                        |
| `c`                 | Write a comment (`⌘/Ctrl+Enter` sends, as `Enter` does)                                               |
| `Enter`             | Send. With a comment, also open the thread to discuss                                                 |
| `Shift+Enter`       | Send a comment and stay in the Inbox                                                                  |
| `a`                 | Annotate the card (below)                                                                             |
| `z`                 | Snooze the card (then `1` in 3 hours, `2` tomorrow 9:00, `3` Monday 9:00); on a snoozed card, wake it |
| `s`                 | Skip (the thread is told you skipped)                                                                 |
| `d`                 | Dismiss any open card, including decisions; asks why, see [Dismissing](#dismissing)                   |
| `r`                 | Keep the answer on record for the project                                                             |
| `u`                 | Undo the last answer, within 12 seconds                                                               |
| `n`                 | Show cards that arrived since                                                                         |
| `o`                 | Open the card's thread                                                                                |
| `g`                 | Open a login card's approval page                                                                     |
| `b`                 | Show or hide the card list (on the right; hidden when the page opens)                                 |

The card list opens on the right with `b` or the **Cards** button, and is hidden each time the page opens. It holds snoozed and recently closed cards, questions waiting in threads, and the phone notification settings. The card list and the card scroll separately.

## Undo

An answer, skip or dismissal is sent 12 seconds after you give it. Until then it shows at the bottom of the Inbox with **Undo** (`u`), which puts the card back with your pick and comment filled in. Press it again to take back the one before. You can close the app meanwhile; your server still sends the answer. Agents see the card as open until then. If sending fails, or the card changed in those seconds, the card comes back and says why. If the server restarts first, the card is open again and nothing was sent.

A comment you take to its thread (`Enter` with a comment) goes at once, and so does the answer to a question asked inside a thread.

## Snooze

`z` (or **Snooze**) puts an open card away until later: in 3 hours, tomorrow at 9:00, or on Monday at 9:00 (this device's time). A snoozed card stays open but leaves the list and the sidebar count. It waits under **Snoozed**, where you can open it and wake it early with `z`. When its time comes it returns to the list, and a decision or login card notifies your phone again. Agents still see it as open.

## History

Cards are never deleted. `t3 inbox history` lists every card on this machine, any status, oldest first, for a look back over what came in and how it ended (a weekly retro, say). Nothing about it goes back to any thread.

- `--since <date>` and `--until <date>` take `2026-12-01` or a full ISO date-time and pick cards by when they were posted. A bare `--until` date includes that whole day (UTC). Without either, every card.
- Each line: posted at, status, who closed it, category, title.
- `--json` prints an array of full cards, each with `history` (`updates`: how often its poster reposted or updated it while open; `snoozes`), its `resolution` (with `closedBy`, `dismissReason`, `dismissNote`), and three computed fields:
  - `closedBy`: `user`, `poster`, `expired`, `about-thread` (you settled, archived or deleted a thread it belongs to) or `superseded`; null while open. Cards closed before this was recorded get it from their status.
  - `answeredAfterSeconds`: from posting to closing; null while open.
  - `matchedRecommendation`: whether the option you picked was the one recommended; null without both.

## Dismissing

Dismissing a decision, question or sign-in tells the thread its answer would go to: the card is set aside, with your reason and note, so don't wait on it. Dismissals within 5 minutes go out as one message, together with [what launched threads report](./launched-thread-reports.md#batched-delivery), and wait while you are writing in that thread. Nothing is sent for info and report cards, or to a thread that is settled, archived or deleted.

Dismissing a card (`d` or **Dismiss**) asks why: `1` already handled, `2` stale, `3` not relevant, `4` wrong context. Press `Enter` on **No reason** to dismiss immediately. After a reason you can type a one-line note; `Enter` dismisses. `Esc` dismisses without a reason (or, in the note, without a note), and `d` again keeps the card. Info cards (**Got it**, **Read**) close without asking.

Agents read the card [history](#history) with `t3_inbox_list` and `since`/`until`; a thread sees only its own cards.

## Same subject, one card

Agents name their cards' `dedupeKey` in different ways, so the server also decides by what a card is about. When a card is posted or updated, the server reads its **subjects**:

- `thread:<id>` for each thread in `--about-thread` (`aboutThreads`). The posting thread and the answer thread do not count: a manager posts many unrelated cards from one thread.
- `pr:<owner>/<repo>#<n>` for each GitHub pull request link (`https://github.com/o/r/pull/12`, with or without `/files` or `#...`; owner and repo in lower case).
- `ticket:<KEY-123>` for each Linear issue link (`https://linear.app/<team>/issue/TWE-123/...`) and each ticket key in `area` or `task`.
- Any you add with `--subject <s>` (repeatable; `subjects` over MCP). `pr:` and `ticket:` subjects and PR or Linear URLs are written the same way as above.

The card shows them in `subjects`. A card with none matches only by `dedupeKey`. To take subjects off an open card, use `t3 inbox update <id> --remove-subject <s>` (repeatable; `removeSubjects` on `t3_inbox_update`). A removed subject does not come back from links or tickets the card already had.

When a card is posted:

1. An open card with the same `dedupeKey` is updated, as always.
2. Else, an open card of the same category that shares a subject is updated instead (same id back, `history.updates` +1).
3. Else, if **you** closed a card of the same category on a shared subject (answered, skipped or dismissed it) less than 7 days ago, the post is **suppressed**: nothing is stored and nothing notifies. Cards closed by their poster, by expiry, by settling a thread or by a newer card never block.

Steps 2 and 3 skip a card whose `dedupeKey` differs from the post's: two cards with their own keys never merge or block each other by subject, such as merge cards for two stacked PRs that link each other. They apply when either side has no key.

A comment without an option leaves the question open, so it does not block for 7 days:

- If you asked for the reply on a new card, the question can be posted again at once.
- If you chose to talk in the thread, it can come back once that thread has gone an hour without a run after your last message there.
- If your comment asks to stop the cards ("stop posting this", "this should not have been a card"), it blocks like a dismissal.

`--subject-version <v>` (`subjectVersion`) names the version the card is about, such as a PR's head commit. A card closed on one version does not block a post that names another; a post with no version is blocked by any.

A suppressed post tells the poster: `t3_inbox_post` returns the closed card as `item` with `suppressed: true`; `t3 inbox post` prints that card's id, writes `suppressed: <id> closed <when> by the user (same subject)` to stderr and exits 0 (`--json` adds `"suppressed": true`). `t3 inbox wait` on that id reports how the card closed. A thread may read a closed card another thread posted with `t3_inbox_get`, without its sign-in details.

## Annotate a card

`a` (or **Annotate**) opens the card's text in [annotation mode](annotate.md): quote passages and add a note to each. Any open card whose answer goes to a thread can be annotated.

- `⌘/Ctrl+Enter` (**Reply in the thread**) sends, then opens the thread, where the agent answers.
- `⌘/Ctrl+Shift+Enter` (**Reply on a card**) sends and keeps you in the Inbox; the agent answers on a new card.

Either way the thread gets one message from you: `[T3 Inbox] <title>: comment`, then each quote as a `>` block with its note, so the thread knows which card and which lines you mean. The card closes as answered. A picked option and a typed comment go along with it. `Esc` leaves and keeps the notes until you send or discard them (in memory only).

## Phone notifications

- Open the server's `https://` address (for example its Tailscale Serve address) in the phone's browser and add it to the home screen. Web push needs https.
- On the Inbox page, turn on notifications for this device. A test notification arrives at once.
- Cards notify by category. Report, login, merge and alert cards notify at once. Design and decision cards (questions included) wait: they ride along with the next notification, or go out together at most every 30 minutes. Info cards never notify. Cards posted within 3 minutes of each other arrive as one notification ("3 cards waiting").
- Nothing is sent while an Inbox page is open on any device, or during quiet hours (set on the same page). Held cards notify when quiet hours end.
- Login codes are never put in a notification.

## Posting from scripts: `t3 inbox`

Every command takes `--base-dir` like other `t3` commands and talks to the running server.

| Command                 | Does                                                                                                                                                                                                                                                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t3 inbox post`         | Post a card. Prints its id (`--json` prints the card). A suppressed post prints the blocking card's id.                                                                                                                                                                                                        |
| `t3 inbox get <id>`     | Print the card as JSON.                                                                                                                                                                                                                                                                                        |
| `t3 inbox list`         | Every card on this machine: open ones and those closed in the last day. `--open` for open ones only (snoozed included), `--thread <id>` for cards posted from, answering to, or about that thread, `--json` for the full cards. Run it before settling a thread so you don't dismiss someone else's open card. |
| `t3 inbox history`      | Every card ever posted here, oldest first; `--since`, `--until`, `--json`. See [History](#history).                                                                                                                                                                                                            |
| `t3 inbox wait <id>`    | Block until the card closes (`--timeout <seconds>`). Prints the answer.                                                                                                                                                                                                                                        |
| `t3 inbox update <id>`  | Change `--title` (or `--area`, `--task` and the risk flags on merge and design cards), `--body`, `--login-url`, `--login-code`, `--expires-in`; `--clear-login`; replace buttons with `--option` (repeatable) or remove them with `--no-options`.                                                              |
| `t3 inbox resolve <id>` | Close it as done (`--note`). Use when the thing it waited for happened.                                                                                                                                                                                                                                        |
| `t3 inbox expire <id>`  | Close it as expired (`--note`). Use when a login code lapses.                                                                                                                                                                                                                                                  |

`post` flags:

- `--kind decision|question|login|info` is required. Every card but merge and design also needs `--title`.
- `--category report|login|merge|alert|design|decision|info`: how the card notifies and, with `--blocking`, its place in the list (also on `update`). Default: `login` for login cards, `info` for info cards, else `decision`.
- `--body <markdown>`; `--body -` reads stdin.
- `--option id:label[:primary|danger][:comment]`, repeat up to 9. `comment` means the user must say why. Every submitted choice closes the card. To request sign-in after a user chooses Start, post a separate login card.
- `--recommend <option id>`, `--link label=url` (repeatable).
- `--login-url`, `--login-code` for a login card (the url is required).
- `--answer-to <thread id>`: the thread that receives the answer. Default `$T3CODE_THREAD_ID`, which agent shells have set. `--answer-to none` records a choice without sending it. Comments still follow the routing above.
- `--dedupe-key <key>`: an open card with the same key is updated instead of a new one posted (same id back).
- `--supersedes <card id>`: closes that card as superseded.
- `--blocking stopped|holds-up|nothing`: what waits for the answer. `stopped`: the poster cannot go on. `holds-up`: the work named in `--holds-up` waits. `nothing`: nothing waits. Merge, design and decision cards are refused without it, unless `--holds-up` is given.
- `--holds-up <thing>` (repeatable): what waits on this card.
- `--about-thread <thread id>` (repeatable): a thread the card is about, such as the worker a manager posts for. Settling it closes the card.
- `--subject <s>` (repeatable) and `--subject-version <v>`: see [Same subject, one card](#same-subject-one-card).
- `--expires-in <seconds>`: the card expires by itself.

`wait` exit codes:

| Exit | Card ended as                       |
| ---- | ----------------------------------- |
| 0    | answered or resolved                |
| 3    | skipped or dismissed                |
| 4    | expired or superseded               |
| 5    | still open when `--timeout` ran out |
| 1    | error (unknown card, server down)   |

### Login script example

```sh
id=$(t3 inbox post --kind login --title "AWS prod sign-in" \
  --login-url "$VERIFY_URL" --login-code "$USER_CODE" \
  --expires-in "$CODE_TTL" --dedupe-key aws-login --answer-to none)
# when the code refreshes:
t3 inbox update "$id" --login-code "$NEW_CODE" --expires-in "$CODE_TTL"
# when sign-in succeeds:
t3 inbox resolve "$id" --note "Signed in"
# when the code lapses unused:
t3 inbox expire "$id"
```

## For agents: MCP tools

`t3_inbox_post`, `t3_inbox_update`, `t3_inbox_resolve`, `t3_inbox_get` and `t3_inbox_list` take the same fields as the CLI. `answerTo` defaults to the calling thread. A thread sees only its own cards. Linked machines cannot post or answer through these tools; answers come only from the page.
