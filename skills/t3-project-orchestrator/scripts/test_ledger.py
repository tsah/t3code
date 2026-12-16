"""Run directly with Python. Each case uses a private, disposable home."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class ProjectLedger(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.home = home.name

    def ledger(self, *args, project="demo", owner="owner", error=None):
        result = subprocess.run(
            [sys.executable, "-I", str(Path(__file__).resolve().with_name("ledger.py")),
             "--project", project, *args],
            cwd=self.home, env={"HOME": self.home, "T3CODE_THREAD_ID": owner},
            capture_output=True, text=True,
        )
        if error:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(error, result.stderr)
            return
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_decision(self):
        self.ledger("start", "a", "Choose cache policy")
        self.ledger("record", "a", "1", "active", "Investigating", "--worker", "w")
        self.ledger("record", "a", "2", "waiting", "Cache?", "--recommend", "No")
        card = self.ledger("card", "a")
        self.assertEqual(card["answerTo"], "owner")
        self.assertIn("Cache?", card["body"])
        self.assertEqual((card["blocking"], card["holdsUp"]), ("holds-up", ["a"]))
        self.assertEqual(card, self.ledger("card", "a"))
        self.ledger("record", "a", "3", "active", "User declined")
        self.ledger("card", "a", error="waiting")
        self.ledger("record", "a", "4", "waiting", "Retry?", "--recommend", "Yes")
        second = self.ledger("card", "a")
        self.assertEqual(card["dedupeKey"], second["dedupeKey"])
        self.assertNotEqual(card["subjectVersion"], second["subjectVersion"])
        self.ledger("record", "a", "5", "done", "User cancelled")
        self.assertEqual(self.ledger("list"), [])
        self.assertEqual(self.ledger("list", "--all")[0]["worker"], "w")
        self.assertEqual(len(self.ledger("history", "a")), 6)
        self.ledger("record", "a", "6", "active", "oops", error="Invalid transition")

    def test_ownership_and_conflicts(self):
        self.ledger("start", "a", "Task", owner="", error="--owner")
        self.ledger("start", "a", "Task")
        self.ledger("start", "a", "Duplicate", error="already exists")
        self.ledger("record", "a", "1", "active", "Wrong owner", owner="w", error="owner")
        self.ledger("record", "a", "1", "waiting", "Question", error="--recommend")
        self.ledger("record", "a", "1", "paused", "User requested pause")
        self.ledger("record", "a", "1", "done", "Late", error="Stale")
        self.assertEqual(len(self.ledger("list", "--state", "paused")), 1)
        self.assertEqual(self.ledger("list", project="other"), [])
        self.ledger("start", "a", "Independent", project="other")
        self.assertEqual(len(self.ledger("history", "a")), 2)


if __name__ == "__main__":
    unittest.main()
