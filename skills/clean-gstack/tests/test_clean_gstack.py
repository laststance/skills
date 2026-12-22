"""Safety checks of the clean-gstack scripts, run in a throwaway home folder.

Run: python3 -m unittest discover -s skills/clean-gstack/tests
"""
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"
sys.path.insert(0, str(SCRIPTS))
import scan  # noqa: E402


class TemporaryHome(unittest.TestCase):
    """Give each test its own home, state root and a `trash` command that only moves files there."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.state = self.home / ".gstack"
        (self.home / ".Trash").mkdir()
        self.tool("trash", 'mv "$1" "$HOME/.Trash/"')
        self.env = {"HOME": str(self.home), "GSTACK_STATE_ROOT": str(self.state), "PATH": f"{self.home}/bin:/usr/bin:/bin:/usr/sbin",
                    "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
                    "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"}

    def tool(self, name, body):
        path = self.home / "bin" / name
        path.parent.mkdir(exist_ok=True)
        path.write_text(f"#!/bin/bash\n{body}\n")
        path.chmod(0o755)

    def old_file(self, name, text="x"):
        path = self.state / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        week_ago = time.time() - 7 * 86400
        for p in [path, *path.parents]:
            if self.state in [p, *p.parents]:
                os.utime(p, (week_ago, week_ago))
        return path

    def stage(self, *args, paths):
        return subprocess.run([sys.executable, str(SCRIPTS / "stage.py"), *args, "-"], input="\n".join(paths),
                              capture_output=True, text=True, env=self.env).stdout

    def trashed(self, name):
        return [p for p in (self.home / ".Trash").glob(f"gstack-cleanup-*/{name}")]


class StageTest(TemporaryHome):
    def test_preview_leaves_every_file_in_place(self):
        # Arrange
        log = self.old_file("projects/app/logs/run.log")
        # Act
        out = self.stage(paths=["projects/app/logs"])
        # Assert
        self.assertIn("1 to move", out)
        self.assertTrue(log.exists())

    def test_finished_work_lands_in_the_trash_with_its_original_layout(self):
        # Arrange
        log = self.old_file("projects/app/logs/run.log")
        # Act
        self.stage("--apply", paths=["projects/app/logs"])
        # Assert
        self.assertFalse(log.exists())
        self.assertEqual(len(self.trashed("projects/app/logs/run.log")), 1)
        self.assertEqual(len(self.trashed("MANIFEST.txt")), 1)

    def test_whole_project_stays_until_it_is_named_as_gone(self):
        # Arrange
        doc = self.old_file("projects/app/learnings.jsonl")
        # Act
        refused = self.stage("--apply", paths=["projects/app"])
        # Assert
        self.assertIn("pass --gone app", refused)
        self.assertTrue(doc.exists())
        # Act
        self.stage("--apply", "--gone", "app", paths=["projects/app"])
        # Assert
        self.assertFalse(doc.exists())

    def test_memory_settings_and_git_history_of_gstack_never_move(self):
        # Arrange
        names = ["projects/app/learnings.jsonl", "projects/app/pregate.json", "config.yaml", ".git/HEAD", "security/egress.jsonl"]
        files = [self.old_file(n) for n in names]
        # Act
        out = self.stage("--apply", paths=names + ["projects", ".git", "security"])
        # Assert
        self.assertIn("0 to move", out)
        self.assertTrue(all(f.exists() for f in files))

    def test_path_outside_the_state_root_never_moves(self):
        # Arrange
        self.state.mkdir()
        outside = self.home / "documents.txt"
        outside.write_text("x")
        # Act
        out = self.stage("--apply", paths=["../documents.txt", str(outside)])
        # Assert
        self.assertIn("0 to move", out)
        self.assertTrue(outside.exists())

    def test_saved_login_stays_for_the_owner_to_decide(self):
        # Arrange
        cookies = self.old_file("auth-states/chrome-cookies-state.json")
        # Act
        out = self.stage("--apply", paths=["auth-states"])
        # Assert
        self.assertIn("may hold a login", out)
        self.assertTrue(cookies.exists())

    def test_review_of_an_auth_branch_is_not_taken_for_a_login(self):
        # Arrange
        self.old_file("projects/app/fix-auth-flow-reviews.jsonl")
        # Act
        out = self.stage(paths=["projects/app/fix-auth-flow-reviews.jsonl"])
        # Assert
        self.assertIn("1 to move", out)

    def test_work_changed_today_stays(self):
        # Arrange
        self.old_file("projects/app/ship/old.log")
        (self.state / "projects/app/ship/new.log").write_text("x")
        # Act
        out = self.stage("--apply", paths=["projects/app/ship"])
        # Assert
        self.assertIn("changed too recently", out)
        self.assertTrue((self.state / "projects/app/ship/old.log").exists())

    def test_file_open_in_a_running_process_stays(self):
        # Arrange
        log = self.old_file("projects/app/logs/run.log")
        # Act
        with open(log):
            out = self.stage("--apply", paths=["projects/app/logs"])
        # Assert
        self.assertIn("open in a running process", out)
        self.assertTrue(log.exists())

    def test_uncommitted_code_is_named_in_the_plan(self):
        # Arrange
        self.old_file("projects/app/worktree-archive/fixer.patch")
        # Act
        out = self.stage(paths=["projects/app/worktree-archive"])
        # Assert
        self.assertIn("HOLDS CODE: fixer.patch", out)


class UnpublishTest(TemporaryHome):
    def setUp(self):
        super().setUp()
        lock = self.home / "checkout/bin/gstack-brain-lock.sh"
        lock.parent.mkdir(parents=True)
        lock.write_text("gstack_brain_lock_acquire() { :; }\ngstack_brain_lock_release() { :; }\n")
        self.env["GSTACK_CHECKOUT"] = str(self.home / "checkout")
        self.git("init", "-q", "--bare", "-b", "main", str(self.home / "remote.git"), cwd=self.home)
        self.old_file("projects/gone/design.md")
        self.old_file("projects/alive/design.md")
        self.git("init", "-q", "-b", "main")
        self.git("add", ".")
        self.git("commit", "-q", "-m", "first")
        self.git("remote", "add", "origin", str(self.home / "remote.git"))
        self.git("push", "-q", "-u", "origin", "main")

    def git(self, *args, cwd=None):
        return subprocess.run(["git", *args], cwd=cwd or self.state, env=self.env, check=True, capture_output=True, text=True).stdout

    def unpublish(self, *args):
        p = subprocess.run(["bash", str(SCRIPTS / "unpublish.sh"), *args], env=self.env, capture_output=True, text=True)
        return p.returncode, p.stdout + p.stderr

    def published(self):
        return self.git("ls-tree", "-r", "--name-only", "main", cwd=self.home / "remote.git").split()

    def test_only_the_named_project_leaves_the_repository(self):
        # Arrange
        for name in ("gone", "alive"):
            (self.state / f"projects/{name}/design.md").unlink()
            (self.state / f"projects/{name}").rmdir()
        # Act
        code, out = self.unpublish("--apply", "gone")
        # Assert
        self.assertEqual(code, 0, out)
        self.assertEqual(self.published(), ["projects/alive/design.md"])

    def test_project_still_on_disk_stays_published(self):
        # Act
        code, out = self.unpublish("--apply", "gone")
        # Assert
        self.assertEqual(code, 1)
        self.assertIn("still on disk", out)
        self.assertEqual(self.published(), ["projects/alive/design.md", "projects/gone/design.md"])

    def test_preview_publishes_nothing(self):
        # Arrange
        (self.state / "projects/gone/design.md").unlink()
        (self.state / "projects/gone").rmdir()
        # Act
        code, out = self.unpublish("gone")
        # Assert
        self.assertEqual(code, 0, out)
        self.assertIn("preview only", out)
        self.assertEqual(self.published(), ["projects/alive/design.md", "projects/gone/design.md"])


class ScanTest(TemporaryHome):
    def test_folder_name_with_an_underscore_is_found_from_its_cache_key(self):
        # Arrange
        (self.home / "work/my_app").mkdir(parents=True)
        # Act
        found = scan.decode_key("work_my_app", self.home)
        # Assert
        self.assertEqual(found, self.home / "work/my_app")

    def test_deleted_folder_is_not_reported_as_existing(self):
        # Arrange
        (self.home / "work").mkdir()
        # Act
        found = scan.decode_key("work_app", self.home)
        # Assert
        self.assertIsNone(found)

    def test_github_outage_is_not_reported_as_a_missing_project(self):
        # Arrange
        answers = {"HTTP 404": "missing", "HTTP 403: rate limit": "unknown", "could not resolve host": "unknown"}
        for error, expected in answers.items():
            with mock.patch.object(scan, "run", return_value=(1, "", error)):
                # Act
                state, _ = scan.find_repo("app", {"owner/app"}, ["owner"])
            # Assert
            self.assertEqual(state, expected, error)

    def test_repository_moved_to_another_owner_is_found(self):
        # Arrange
        def answer(*cmd, **_):
            return (0, "new-owner/app\n", "") if cmd[2] == "repos/new-owner/app" else (1, "", "HTTP 404")
        # Act
        with mock.patch.object(scan, "run", side_effect=answer):
            found = scan.find_repo("old-owner-app", set(), ["old-owner", "new-owner"])
        # Assert
        self.assertEqual(found, ("found", "new-owner/app"))

    def test_worktree_with_a_commit_that_exists_only_here_is_marked_as_not_pushed(self):
        # Arrange
        def git(*args, cwd):
            subprocess.run(["git", *args], cwd=cwd, env=self.env, check=True, capture_output=True)
        remote, checkout = self.home / "remote.git", self.home / "checkout"
        git("init", "-q", "--bare", "-b", "main", str(remote), cwd=self.home)
        git("clone", "-q", str(remote), str(checkout), cwd=self.home)
        git("commit", "-q", "--allow-empty", "-m", "first", cwd=checkout)
        git("push", "-q", "origin", "HEAD:main", cwd=checkout)
        for name in ("pushed", "local-only"):
            git("worktree", "add", "-q", "-b", name, str(self.home / name), cwd=checkout)
        git("commit", "-q", "--allow-empty", "-m", "second", cwd=self.home / "local-only")
        # Act
        with mock.patch.object(scan, "CHECKOUT", checkout):
            rows = {r["branch"]: r["pushed"] for r in scan.scan_worktrees()}
        # Assert
        self.assertEqual(rows, {"pushed": True, "local-only": False})


if __name__ == "__main__":
    unittest.main()
