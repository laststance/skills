"""Exercise the sorting page builder through the same CLI used by an installed skill."""

import copy
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest


SKILL = Path(__file__).resolve().parents[1]
SCRIPT = SKILL / "scripts/triage.py"


def documented_example():
    """The example in the handoff reference must itself be a valid ideas.json."""
    reference = (SKILL / "references/handoff.md").read_text(encoding="utf-8")
    return json.loads(re.search(r"## ideas\.json\s+```json\n(.*?)```", reference, re.S).group(1))


class TriageTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        self.data = documented_example()

    def build(self, data):
        source = self.folder / "ideas.json"
        source.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        return subprocess.run([sys.executable, SCRIPT, source], capture_output=True, encoding="utf-8")

    def embedded(self):
        page = (self.folder / "triage.html").read_text(encoding="utf-8")
        return re.search(r'<script type="application/json" id="data">(.*?)</script>', page, re.S).group(1)

    def test_documented_example_is_embedded_unchanged(self):
        result = self.build(self.data)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(result.stdout.strip()), (self.folder / "triage.html").resolve())
        self.assertEqual(json.loads(self.embedded()), self.data)

    def test_text_cannot_close_the_script_element(self):
        self.data["ideas"][0]["title"] = "</script><script>alert(1)</script><!--"
        self.assertEqual(self.build(self.data).returncode, 0)
        self.assertNotIn("<", self.embedded())
        self.assertEqual(json.loads(self.embedded()), self.data)

    def test_every_documented_part_is_accepted_and_drawn(self):
        reference = (SKILL / "references/handoff.md").read_text(encoding="utf-8")
        documented = set(re.findall(r'^\| (.*?) \|', reference, re.M))
        names = {name for cell in documented for name in re.findall(r'`\["(\w+)"', cell)}
        page = (SKILL / "assets/triage.html").read_text(encoding="utf-8")
        drawn = set(re.findall(r"[{,\n ](\w+):(?=\(.*?\)=>|\w+=>)", page[page.index("const P={"):page.index("const isWide")]))
        self.assertEqual(names, drawn)
        samples = [["heading", "a"], ["text", "a"], ["muted", "a"], ["quote", "a"], ["button", "a"], ["option", "a"],
                   ["notice", "a", "b"], ["item", "a", "b"], ["chips", ["a", "b"], 1], ["chips", ["a"]], ["input", "a"],
                   ["message", "a", "b"], ["message", "a", "b", True], ["people", ["a"]], ["progress", 40, "a"],
                   ["number", "1", "a"], ["card", "a", "b"], ["widget", "a", "b"], ["image", 20], ["calendar", "101"],
                   ["audio"], ["photo"], ["table", ["a", "b"], ["c", "d"]], ["board", ["a", "b"], ["c"]]]
        self.assertEqual({sample[0] for sample in samples}, names)
        self.data["ideas"][0]["mock"]["screens"][0]["body"] = samples
        result = self.build(self.data)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_problems_are_named_and_nothing_is_written(self):
        def change(path, value):
            data = copy.deepcopy(self.data)
            target = data
            for key in path[:-1]:
                target = target[key]
            target[path[-1]] = value
            return data

        idea = ["ideas", 0]
        screen = idea + ["mock", "screens", 0, "body", 0]
        for data, message in [
                (change(["schema"], 1), "schema 2"),
                (change(["past_data"], "no"), "past_data"),
                (change(["ideas"], self.data["ideas"] * 2), "position 2"),
                (change(idea + ["pitch"], ""), "Idea 1: pitch"),
                (change(idea + ["parts"], ["same", "same"]), "parts"),
                (change(idea + ["tags"], ["会議"]), "tags"),
                (change(idea + ["problem_source"], "javascript:alert(1)"), "links"),
                (change(idea + ["mock", "accent"], "red"), "accent"),
                (change(screen, ["buton", "a"]), "unknown part 'buton'"),
                (change(screen, ["chips", "a|b"]), "wrong values for 'chips'"),
                (change(screen, ["table", ["a", "b"], ["c"]]), "wrong values for 'table'")]:
            with self.subTest(message):
                result = self.build(data)
                self.assertEqual(result.returncode, 1)
                self.assertIn(message, result.stderr)
                self.assertFalse((self.folder / "triage.html").exists())


if __name__ == "__main__":
    unittest.main()
