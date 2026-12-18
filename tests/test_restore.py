import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HELPER = Path(__file__).resolve().parents[1] / "mods/git-review/file_action.py"


class RestoreTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name).resolve()
        self.file = self.repo / "example [1].txt"
        self.git("init", "-q")
        self.file.write_text("original")
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                 "-c", "commit.gpgsign=false", "commit", "-qm", "fixture")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo)

    def action(self, action, *args):
        return subprocess.check_output(
            [sys.executable, HELPER, action, self.file.name, *args],
            cwd=self.repo, text=True,
        ).strip()

    def token(self):
        return json.loads(self.action("prepare"))["token"]

    def test_stale_restore_is_rejected(self):
        self.file.write_text("draft")
        token = self.token()
        self.file.write_text("external")
        with self.assertRaises(subprocess.CalledProcessError):
            self.action("restore", token)
        self.assertEqual(self.file.read_text(), "external")

    def test_restore_backs_up_working_and_staged_content(self):
        self.file.write_text("staged")
        self.git("add", ".")
        self.file.write_text("working")
        backup = Path(self.action("restore", self.token()))
        self.assertEqual((backup / "index").read_text(), "staged")
        self.assertEqual((backup / "working").read_text(), "working")
        self.assertEqual(self.file.read_text(), "original")
        self.assertEqual(self.git("status", "--porcelain"), b"")
