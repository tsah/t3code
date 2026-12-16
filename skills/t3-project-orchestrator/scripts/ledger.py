"""Small, local task journal for the T3 project orchestrator. Python 3.10+."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import sqlite3

# Only the owning orchestrator writes. A worker reports evidence through T3.
TRANSITIONS = {
    "active": {"active", "waiting", "paused", "done"},
    "waiting": {"active", "paused", "done"},
    "paused": {"active", "done"},
    "done": set(),
}


def required(value):
    if not value.strip():
        raise argparse.ArgumentTypeError("Supply a non-empty value")
    return value.strip()


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True, type=required, help="Stable T3 project ID")
    sub = parser.add_subparsers(dest="action", required=True)
    view = sub.add_parser("list")
    view.add_argument("--state", choices=TRANSITIONS)
    view.add_argument("--all", action="store_true", help="Include completed tasks")
    for action in ("start", "record", "history", "card"):
        cmd = sub.add_parser(action)
        cmd.add_argument("task", type=required)
        if action == "record":
            cmd.add_argument("revision", type=int)
            cmd.add_argument("state", choices=TRANSITIONS)
            cmd.add_argument("note", type=required)
            cmd.add_argument("--worker", type=required)
            cmd.add_argument("--recommend", type=required)
        if action == "start":
            cmd.add_argument("title", type=required)
        if action in ("start", "record"):
            cmd.add_argument("--owner", type=required, default=os.getenv("T3CODE_THREAD_ID"))
    return parser.parse_args()


def run(db, args):
    db.row_factory = sqlite3.Row
    db.execute("""CREATE TABLE IF NOT EXISTS events (
        project TEXT, task TEXT, revision INTEGER, title TEXT, owner TEXT,
        worker TEXT, state TEXT, note TEXT, recommendation TEXT,
        updated TEXT DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(project,task,revision))""")
    if args.action == "list":
        rows = db.execute("""SELECT * FROM events e WHERE project=? AND revision=(
          SELECT max(revision) FROM events WHERE project=e.project AND task=e.task)
          ORDER BY state='waiting' DESC, updated DESC, task""", (args.project,))
        return [dict(row) for row in rows if (
            row["state"] == args.state if args.state else args.all or row["state"] != "done"
        )]

    key = (args.project, args.task)
    if args.action == "history":
        return [dict(row) for row in db.execute(
            "SELECT * FROM events WHERE project=? AND task=? ORDER BY revision", key)]

    db.execute("BEGIN IMMEDIATE")
    old = db.execute("""SELECT * FROM events WHERE project=? AND task=?
                        ORDER BY revision DESC LIMIT 1""", key).fetchone()
    if args.action == "start":
        if old:
            raise ValueError("Task already exists. Read its history before retrying.")
        row = dict(project=args.project, task=args.task, revision=1, title=args.title,
                   owner=args.owner, worker=None, state="active", note=args.title,
                   recommendation=None)
    elif not old:
        raise ValueError("Unknown task")
    elif args.action == "card":
        if old["state"] != "waiting":
            raise ValueError("Only a waiting task has a question")
        digest = hashlib.sha256(json.dumps(key).encode()).hexdigest()[:24]
        return dict(kind="question", title=old["title"],
                    body=old["note"] + "\n\n**Recommendation** " + old["recommendation"],
                    blocking="holds-up", holdsUp=[old["task"]],
                    answerTo=old["owner"], dedupeKey="project-task-" + digest,
                    subjectVersion=str(old["revision"]))
    else:
        if old["owner"] != args.owner:
            raise ValueError("Send this update to the task owner")
        if old["revision"] != args.revision:
            raise ValueError("Stale revision. Read history and reconcile.")
        if args.state not in TRANSITIONS[old["state"]]:
            raise ValueError("Invalid transition. Resume paused work before asking a question.")
        if (args.state == "waiting") != bool(args.recommend):
            raise ValueError("Supply --recommend only and always for waiting tasks")
        row = dict(old)
        row.update(revision=args.revision + 1, state=args.state, note=args.note,
                   worker=args.worker or old["worker"], recommendation=args.recommend)

    if not args.owner:
        raise ValueError("Set --owner to the current T3 thread ID")
    db.execute("""INSERT INTO events
        (project,task,revision,title,owner,worker,state,note,recommendation)
        VALUES (:project,:task,:revision,:title,:owner,:worker,:state,:note,:recommendation)""", row)
    return row


if __name__ == "__main__":
    args = arguments()
    root = Path.home() / ".local" / "state" / "t3-project-orchestrator"
    os.umask(0o077)
    try:
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        with sqlite3.connect(root / "tasks.sqlite3", timeout=10) as db:
            result = run(db, args)
        print(json.dumps(result, ensure_ascii=False))
    except (ValueError, sqlite3.Error, OSError) as exc:
        raise SystemExit(str(exc))
