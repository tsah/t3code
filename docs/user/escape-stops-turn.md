# Escape stops the turn (fork-only)

Pressing `Esc` in the composer while the agent is working stops the running turn, as the stop button does. Upstream handles an empty composer. The fork also handles a composer with a draft.

## When Esc stops the turn

All of these must hold:

- The cursor is in the thread's composer, or outside editable fields, the terminal and the preview.
- A turn is running or connecting.
- Nothing else in the composer or on screen uses that `Esc` first (below).

Holding `Esc` down does not repeat the stop, and an `Esc` that ends IME input (for example Japanese or Chinese text entry) never stops.

## When Esc does something else

`Esc` goes to the first of these that applies, and the turn keeps running:

- An open menu, popup, select list, dialog or sheet closes.
- An open `/` command or `@` mention menu in the composer closes.
- A message held until its images finish preparing is cancelled instead of sent.
- The **Find** bar in the thread closes.

Press `Esc` again to stop the turn.

`Esc` does nothing to the turn when the cursor is outside the composer (for example in the conversation or a terminal) or when no turn is running.

In a side chat inside the main window, `Esc` does not stop either thread. In a thread pop-out window, `Esc` in its composer stops that thread.

## Turn it off or change the key

The shortcut is the `thread.stop` command (**Thread: Stop** in **Settings → Keybindings**). The fork adds `Esc` when the composer has focus and a turn is running (`composerFocus && turnRunning`) alongside the upstream shortcut.

- To turn it off, choose **Unassign** from its row menu.
- To use another key, rebind it there or in `keybindings.json`, for example:

```json
{ "key": "mod+.", "command": "thread.stop", "when": "composerFocus && turnRunning" }
```

A key other than `Esc` stops the turn at once, without waiting for menus to take it first. See [Keybindings](keybindings.md).
