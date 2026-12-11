# Usage-limit takeover (fork-only)

When a thread stops on a provider's usage limit, it can switch in place to the next provider instance (another account or another provider) and carry on with the work.

This exists only in this fork.

## Turn it on

It is off by default.

- **Settings → Usage-limit takeover → Switch provider on usage limits** turns it on for every thread on this environment. The section is not shown in project settings.
- **Per thread**: open the thread, then the command palette, and pick **Usage-limit takeover**: **Follow the global setting**, **On for this thread** or **Off for this thread**. The row shows whether it is on for the open thread. It only appears if you may change this environment's settings.

Both are stored under `forkUsageTakeover` in the server's `userdata/settings.json` (`~/.t3/userdata/settings.json` by default):

| Key       | Value                                                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled` | `true` turns it on for every thread. Default `false`.                                                                                                                           |
| `chain`   | Provider instance ids in the order to try. Default empty (see below).                                                                                                           |
| `threads` | Per-thread overrides by thread id: `"on"`, `"off"` or `"inherit"` (follow `enabled`). Choosing **Follow the global setting** stores `"inherit"` rather than removing the entry. |

## Which instance takes over

- **Empty chain** (the default): every instance the server lists, in the order shown under **Settings → Providers**.
- **Your own chain** (**Fallback order** in Settings, `chain` in settings.json): a priority list. Add instances with the buttons under the list, reorder them with the arrows.

Either way the list is tried from the top, every time. So put every account of one provider before the next provider: when the third Claude account hits its limit, the first two are tried again before Codex.

The first instance that can run is picked. An instance is skipped when it is:

| Skip reason       | Meaning                                                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- |
| `already tried`   | It already ran this thread since the last message someone sent, including the limited one. Takeovers never loop back. |
| `unknown`         | The chain names an instance the server does not have.                                                                 |
| `disabled`        | The instance is turned off, or turned off for this thread's project.                                                  |
| `unauthenticated` | It is signed out.                                                                                                     |
| `not ready`       | It is not installed, not available, or its status is not ready.                                                       |
| `no model`        | It has no model to run.                                                                                               |
| `usage limited`   | Its own usage window is used up for the chosen model.                                                                 |

The thread keeps its model when the new instance offers it, otherwise it uses the new instance's default model. Model options (such as reasoning effort) carry over only to the same provider and the same model.

A message you send starts a fresh chain, so every instance can be tried again after that.

## What happens

- Takeover starts only when a run actually stops with a usage-limit error. It acts once per stopped run.
- Only top-level threads take over. Subagent threads and workflow steps are skipped; their parent decides what happens next.
- The thread switches the way a manual model switch in the composer does, so the new provider gets the conversation through a [portable handoff](./portable-handoffs.md) when it cannot resume the old session.
- T3 Code then sends one message (shown as T3 Code's, not yours) telling the new provider which provider hit its limit, to continue from where it stopped, to read earlier messages with `t3_thread_read` if it needs more context, and to check `git status` and `git diff` before redoing anything.

The stopped run shows one notice:

| Notice                   | When                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| **Switched provider**    | The thread moved to the named instance and model and continues there.                    |
| **No takeover possible** | No other instance could continue. The notice lists each instance and why it was skipped. |
| **Takeover failed**      | An instance was picked but the switch failed. The notice gives the error.                |

There is no button or command to start a takeover by hand. To move a stopped thread yourself, pick another model in the composer and send.

## Example: several Claude accounts and Codex

Each Claude account is its own provider instance with its own `CLAUDE_CONFIG_DIR` (the `homePath` setting). [Claude: Multiple accounts and presets](./providers-claude.md#multiple-accounts-and-presets) explains how to sign each one in and add it in **Settings → Providers**. The same instances in settings.json, with a takeover chain:

```json
{
  "providerInstances": {
    "claudeAgent": {
      "driver": "claudeAgent"
    },
    "claude_personal": {
      "driver": "claudeAgent",
      "displayName": "Claude (personal)",
      "config": { "homePath": "~/.claude_personal" }
    },
    "claude_team": {
      "driver": "claudeAgent",
      "displayName": "Claude (team)",
      "config": { "homePath": "~/.claude_team" }
    },
    "codex": {
      "driver": "codex"
    }
  },
  "forkUsageTakeover": {
    "enabled": true,
    "chain": ["claudeAgent", "claude_personal", "claude_team", "codex"],
    "threads": {
      "<thread id>": "off"
    }
  }
}
```

A thread on `claude_personal` that hits its limit tries `claude_team`, then `codex`, then `claudeAgent`. Codex does not offer Claude models, so a switch to it uses Codex's default model.

Instance ids start with a letter and use only letters, digits, `_` and `-`. The built-in instance of each provider has the provider's own id (`claudeAgent`, `codex`).
