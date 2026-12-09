# Annotate replies

Annotation mode lets you quote passages from assistant replies and comment on them without touching the mouse. Each annotation becomes an assistant quote with your note as its comment, exactly as if you had selected the text and cited it.

Open it with `mod+y` (**Thread: Annotate Replies** in **Settings → Keybindings**), or run **Annotate replies** from the command palette. It opens on the reply on screen. When several replies are on screen it numbers them first: press a number to pick one, `Enter` for the bottom one, `Esc` to cancel. With no reply on screen it opens on the last reply.

| Keys                     | Action                                                      |
| ------------------------ | ----------------------------------------------------------- |
| `h` `j` `k` `l` / arrows | Move by character or line                                   |
| `w` / `b` / `e`          | Next word / previous word / end of word                     |
| `0` / `^` / `$`          | Line start / first non-blank / line end                     |
| `g` / `G`                | Top / last line                                             |
| `PageDown` / `PageUp`    | Down / up a page, keeping the cursor's place on screen      |
| `Ctrl+d` / `Ctrl+u`      | Down / up half a page                                       |
| `v` / `V`                | Select characters / whole lines (press again to stop)       |
| `a` or `Enter`           | Annotate the selection, or edit the note under the cursor   |
| `n` / `N`                | Next / previous annotation in this reply                    |
| `c` / `d`                | Edit / delete the annotation under the cursor               |
| `[` / `]`                | Previous / next reply                                       |
| `mod+Enter`              | Send all annotations as your next message                   |
| `mod+Shift+Enter`        | Put them in the composer so you can add text before sending |
| `D` (twice)              | Discard all annotations                                     |
| `Esc`                    | Leave the selection, the note, or annotation mode           |

A table row counts as one line: `0`, `$`, `j`, `k` and `V` work on whole rows.

Notes are optional; an empty note sends a plain quote. In the note field, `Shift+Enter` adds a line and `Esc` cancels.

Leaving with `Esc` keeps your annotations for that thread until you send or discard them, so you can step back into the conversation and return. They are kept in memory only and are lost when the app reloads.

Sending follows the composer's usual rules: while a turn is running, the message is queued or steers the agent depending on your follow-up setting. You can also select text with the mouse and press `a` to annotate it.

Inbox cards can be annotated the same way: press `a` on a card. See [Inbox](inbox.md#annotate-a-card).
