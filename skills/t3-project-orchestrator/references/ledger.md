# Task ledger

Use Python 3.10+ on the project host. The helper uses only the standard library. The database is at `~/.local/state/t3-project-orchestrator/tasks.sqlite3`. All worktrees under the same OS account share it. The project ID separates projects. The owner check prevents accidental writes by another role. Anyone with access to that account can read the database or supply an ID.

Set the two variables from the actual T3 project and skill path. In a shell without `T3CODE_THREAD_ID`, pass `--owner` followed by your own thread ID on each write. Never supply another thread's ID to take over a row.

```sh
skill="$HOME/dev/t3code-fork/skills/t3-project-orchestrator"
project="YOUR_T3_PROJECT_ID"
project_ledger() { python3 "$skill/scripts/ledger.py" --project "$project" "$@"; }
project_ledger list
project_ledger list --state waiting
project_ledger list --all
```

A sample task progresses like this. Run each step when its event actually occurs. Use the latest returned revision and replace the example worker ID.

```sh
project_ledger start exports-1 "Check how long exports can be cached"
project_ledger record exports-1 1 active "Worker inspecting cache" --worker WORKER_ID
project_ledger record exports-1 2 waiting "Can exported figures lag by one minute?" --recommend "Keep live values until the accuracy requirement is clear."
project_ledger card exports-1
```

Pass the JSON from `card` directly as the arguments to T3's `t3_inbox_post`. The command only prepares a question. The answer goes to the owning thread. The posting key is stable per project and task. A new question after resuming has a new subject version. Check for an existing answer before using a new version. If the post fails, keep the task waiting and tell the manager.

After a real answer and verification, for example:

```sh
project_ledger record exports-1 3 active "User requested live figures. Check bypass."
project_ledger record exports-1 4 done "Confirmed the handler bypasses the cache. Export tests passed."
project_ledger history exports-1
```

Each write appends a revision. On a stale revision read history and reconcile before writing. Use `paused` for explicitly deferred work and resume with `active`. A completed task is final. Create a new key for further work. Keep the owner available until the task ends. If an owner is lost, review history with the user before starting a replacement task and link the old key in the new note.
