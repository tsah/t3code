# Launched-thread reports (fork-only)

A thread that starts another with `t3_thread_launch` hears back when that thread is done for now or stuck. It gets an ordinary incoming message, so an orchestrator no longer depends on its workers remembering to report.

The message starts with `[T3 child idle] <title> (<thread id>) · <state>`, followed by the child's last reply, shortened. The state is one of:

- `completed`, `failed`, `interrupted` or `cancelled`: a turn ended, and a few seconds later nothing more was on its way. That means no newer turn, no background work the thread waits on (such as a CI wait) and no running subagent. A turn that ends only to wait on background work sends nothing; the report comes when that work wakes the thread and it finishes.
- `waiting on the user` or `waiting on the user (approval)`: the thread asked a person something.

Details:

- Only `t3_thread_launch` links count. Subagents, delegated tasks and workflow steps report through their own channels.
- Pass `notifyParent: false` to `t3_thread_launch` to launch a thread that never reports.
- Nothing is sent when the parent thread is archived or deleted.
- A report missed while the server was restarting is not sent later.

## Batched delivery

Reports, and the messages a launched thread sends its parent with `t3_thread_send`, do not each start a new turn in the parent. They are gathered into one message that starts with `[T3 child updates]`:

- The first report opens a 5-minute window. Everything that arrives in it is delivered together when it closes.
- While you are writing in the parent thread, delivery waits until 5 minutes after your last message there.
- A thread that waits on you or whose turn failed skips the window, but still waits for you. Its message carries along anything already waiting.
- Each report keeps its own first line, a link to the thread it came from and the time it happened, in the order they happened. A batch survives a server restart.
- To skip the window, a launched thread passes `urgent: true` to `t3_thread_send`, or `--urgent` to `t3 thread send`. The message still waits until 5 minutes after your last message in the parent thread. Other modes (`steer`, `restart`) and sends that ask for a structured result are never batched and reach the parent at once.
- A thread attached by hand (`t3_thread_attach`) sends its parent every `t3_thread_send` this urgent way: no window, but it still waits for you.
- Inbox cards you dismissed travel the same way; see [Dismissing](./inbox.md#dismissing).
- Your own messages and scheduled-task prompts are never batched.

Each delivered batch is recorded in the `fork_child_batches` table of the server's database (`statev2.sqlite`): the parent thread, the number of reports, the first and last report times, when it was delivered, and whether waiting for you delayed it.
