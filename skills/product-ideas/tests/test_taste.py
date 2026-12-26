"""Exercise the taste store through the same CLI used by an installed skill."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/taste.py"


def idea(number, verdict, tags=("search",), **extra):
    return dict({"id": number, "title": f"案{number}", "tags": list(tags), "verdict": verdict}, **extra)


class TasteTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name) / "store"

    def cli(self, *args, stdin="", success=True):
        result = subprocess.run([sys.executable, SCRIPT, *args], input=stdin, capture_output=True,
                                encoding="utf-8", env=dict(os.environ, PRODUCT_IDEAS_HOME=str(self.home),
                                                           PYTHONIOENCODING="utf-8"))
        if success:
            self.assertEqual(result.returncode, 0, result.stderr)
            return json.loads(result.stdout)
        self.assertNotEqual(result.returncode, 0)
        return result.stderr

    def record(self, project, run, *ideas, past=True, flags=(), success=True):
        payload = json.dumps({"past_data": past, "ideas": ideas}, ensure_ascii=False)
        return self.cli("record", project, run, "-", *flags, stdin=payload, success=success)

    def test_every_verdict_part_and_note_is_recalled_with_its_project(self):
        self.record("notes-app", "one", idea(1, "like"), idea(2, "dislike", note="通知が多い"),
                    idea(3, "partial", liked_parts=["再開カード"], disliked_parts=["毎朝の通知"]))

        past = self.cli("recall", "--past", "yes")

        self.assertEqual(past["totals"], {"liked": 1, "partial": 1, "disliked": 1})
        self.assertEqual([item["verdict"] for item in past["recent"]], ["like", "dislike", "partial"])
        self.assertEqual(past["recent"][1]["note"], "通知が多い")
        self.assertEqual({item["project"] for item in past["recent"]}, {"notes-app"})
        self.assertEqual(past["liked_parts"], [{"part": "再開カード", "title": "案3", "project": "notes-app"}])
        self.assertEqual(past["disliked_parts"], [{"part": "毎朝の通知", "title": "案3", "project": "notes-app"}])

    def test_tendencies_span_projects_and_can_be_limited_to_one(self):
        self.record("alpha", "one", idea(1, "like", ["search", "mobile"]))
        self.record("beta", "one", idea(1, "dislike", ["search"]))

        everything = self.cli("recall", "--past", "yes")
        alpha = self.cli("recall", "--past", "yes", "--project", "alpha")

        self.assertEqual(everything["runs"], 2)
        self.assertEqual(everything["tags"], [
            {"tag": "search", "liked": 1, "partial": 0, "disliked": 1},
            {"tag": "mobile", "liked": 1, "partial": 0, "disliked": 0}])
        self.assertEqual([item["project"] for item in everything["recent"]], ["beta", "alpha"])
        self.assertEqual(alpha["ideas"], 1)
        self.assertEqual(alpha["totals"]["disliked"], 0)

    def test_answering_no_reveals_nothing_and_does_not_open_the_store(self):
        self.record("alpha", "one", idea(1, "like"))
        (self.home / "taste.sqlite3").write_bytes(b"not a database")

        self.assertEqual(self.cli("recall", "--past", "no"), {"past_data": False})
        self.assertEqual(self.cli("recall", "--past", "no", "--project", "alpha"), {"past_data": False})
        self.cli("recall", "--past", "yes", success=False)

    def test_results_of_a_fresh_start_are_still_recorded_for_later(self):
        self.record("alpha", "fresh", idea(1, "like"), past=False)

        self.assertEqual(self.cli("recall", "--past", "yes")["recent"][0]["title"], "案1")

    def test_the_owner_must_be_asked_before_recalling(self):
        self.assertIn("--past", self.cli("recall", success=False))

    def test_first_use_has_no_tendencies(self):
        past = self.cli("recall", "--past", "yes")

        self.assertEqual((past["ideas"], past["tags"], past["recent"]), (0, [], []))

    def test_repeating_is_harmless_and_changing_needs_replace(self):
        self.record("alpha", "one", idea(1, "like"))
        self.record("alpha", "one", idea(1, "like"))
        self.assertIn("--replace", self.record("alpha", "one", idea(1, "dislike"), success=False))
        self.assertEqual(self.cli("recall", "--past", "yes")["totals"]["liked"], 1)

        self.record("alpha", "one", idea(1, "dislike"), flags=["--replace"])

        self.assertEqual(self.cli("recall", "--past", "yes")["totals"], {"liked": 0, "partial": 0, "disliked": 1})

    def test_forget_removes_only_the_named_run(self):
        self.record("alpha", "one", idea(1, "like"))
        self.record("alpha", "two", idea(1, "dislike"))

        self.cli("forget", "alpha", "one")

        self.assertEqual([item["run"] for item in self.cli("recall", "--past", "yes")["recent"]], ["two"])
        self.assertIn("Unknown run", self.cli("forget", "alpha", "one", success=False))

    def test_invalid_results_are_refused_without_saving_any_idea(self):
        invalid = {
            "partial without parts": idea(2, "partial"),
            "unknown verdict": idea(2, "maybe"),
            "no tags": idea(2, "like", []),
            "misspelled field": idea(2, "like", likedParts=["x"]),
            "duplicate id": idea(1, "like"),
            "missing verdict": {"id": 2, "title": "案", "tags": ["search"]},
        }
        for name, broken in invalid.items():
            with self.subTest(name):
                self.assertIn("Taste:", self.record("alpha", "one", idea(1, "like"), broken, success=False))
        self.assertEqual(self.cli("recall", "--past", "yes")["ideas"], 0)

    def test_counts_cover_all_ideas_when_the_recent_list_is_shortened(self):
        for run in range(4):
            self.record("alpha", f"run-{run}", *(idea(number, "like") for number in range(1, 21)))

        past = self.cli("recall", "--past", "yes")

        self.assertEqual((past["ideas"], past["totals"]["liked"], len(past["recent"])), (80, 80, 60))
        self.assertEqual(past["recent"][0]["run"], "run-3")


if __name__ == "__main__":
    unittest.main()
