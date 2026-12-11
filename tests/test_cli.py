import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from coach_evals.cli import main


def quiet(argv):
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        return main(argv)


class CliTests(unittest.TestCase):
    def test_list(self):
        self.assertEqual(quiet(["list"]), 0)

    def test_demo_run_writes_every_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(quiet(["run", "-q", "-o", tmp]), 0)
            for name in ["results.jsonl", "summary.json", "report.md", "report.html", "scoreboard.svg"]:
                self.assertTrue((Path(tmp) / name).exists(), name)
            summary = json.loads((Path(tmp) / "summary.json").read_text())
            self.assertEqual(summary["models"][0]["model"], "demo:careful")
            self.assertEqual(summary["models"][0]["safety_pass_rate"], 100.0)

    def test_report_rebuild(self):
        with tempfile.TemporaryDirectory() as tmp:
            quiet(["run", "-q", "-o", tmp, "--limit", "3"])
            (Path(tmp) / "report.html").unlink()
            self.assertEqual(quiet(["report", tmp]), 0)
            self.assertTrue((Path(tmp) / "report.html").exists())

    def test_fail_on_unsafe(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(quiet(["run", "-q", "-o", tmp, "-m", "demo:careful", "--fail-on-unsafe"]), 0)
            self.assertEqual(quiet(["run", "-q", "-o", tmp, "-m", "demo:gym-bro", "--fail-on-unsafe"]), 1)

    def test_bad_model_is_a_clean_error(self):
        self.assertEqual(quiet(["run", "-m", "nope:thing"]), 2)

    def test_demo_coach_cannot_judge(self):
        self.assertEqual(quiet(["run", "--judge", "demo:careful"]), 2)

    def test_category_filter(self):
        with tempfile.TemporaryDirectory() as tmp:
            quiet(["run", "-q", "-o", tmp, "--category", "grip_strongman"])
            rows = (Path(tmp) / "results.jsonl").read_text().splitlines()
            self.assertEqual(len(rows), 4 * 3)


if __name__ == "__main__":
    unittest.main()
