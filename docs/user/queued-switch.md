# Queued provider switch (fork-only)

An agent can move a thread to another provider instance or model with `t3_thread_configure`. Upstream refuses that while the thread's session still runs background agents or commands, because the switch would end them. With `whenIdle: true` the switch waits instead.

This exists only in this fork.

## Use it

```json
{
  "threadId": "<thread id>",
  "modelSelection": { "instanceId": "claudeAgent_claude_personal", "model": "claude-opus-5-5" },
  "whenIdle": true
}
```

- **Nothing blocks it:** the switch applies at once, as without `whenIdle`. The tool returns `sequence`.
- **Background work blocks it:** the switch is saved and the tool returns `queued: true`. Any other refusal (a disabled instance, a mode you may not pick) still fails at once.

## When a saved switch applies

- Right after each of the thread's turns ends, and every minute in between.
- It waits while a turn runs, and while background agents or commands keep refusing it. Then it applies the same switch the tool would have made.
- One saved switch per thread. A newer `whenIdle` call replaces it, and a switch that applies at once drops it.
- Saved switches are kept in the server's database, so they survive a restart.
- If the thread is deleted, or the switch fails for another reason, it is dropped and the server log records why (`fork.queued-switch.*`).
