# Launched-thread reports (fork-only)

A thread that starts another with `t3_thread_launch` hears back when that thread is done for now or stuck. It gets one ordinary incoming message, so an orchestrator no longer depends on its workers remembering to report.

The message starts with `[T3 child idle] <title> (<thread id>) · <state>`, followed by the child's last reply, shortened. The state is one of:

- `completed`, `failed`, `interrupted` or `cancelled`: a turn ended, and a few seconds later nothing more was on its way. That means no newer turn, no background work the thread waits on (such as a CI wait) and no running subagent. A turn that ends only to wait on background work sends nothing; the report comes when that work wakes the thread and it finishes.
- `waiting on the user` or `waiting on the user (approval)`: the thread asked a person something.

Details:

- Only `t3_thread_launch` links count. Subagents, delegated tasks and workflow steps report through their own channels.
- Pass `notifyParent: false` to `t3_thread_launch` to launch a thread that never reports.
- Nothing is sent when the parent thread is archived or deleted.
- A report missed while the server was restarting is not sent later.
