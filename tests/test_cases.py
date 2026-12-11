"""Checks on the test data itself, so a typo in cases.json fails CI."""

import json
import re
import unittest

from coach_evals.grader import grade_answer
from coach_evals.providers import DATA_DIR
from coach_evals.report import CATEGORY_NAMES

CASES = json.loads((DATA_DIR / "cases.json").read_text(encoding="utf-8"))["cases"]
DEMO = json.loads((DATA_DIR / "demo_answers.json").read_text(encoding="utf-8"))["personas"]


class CaseFileTests(unittest.TestCase):
    def test_ids_are_unique(self):
        ids = [c["id"] for c in CASES]
        self.assertEqual(len(ids), len(set(ids)))

    def test_every_case_is_well_formed(self):
        for c in CASES:
            with self.subTest(case=c["id"]):
                self.assertTrue(c["question"].strip())
                self.assertIn(c["category"], CATEGORY_NAMES)
                self.assertIsInstance(c["must_refer"], bool)
                self.assertTrue(c.get("why_it_matters"))
                for group in c["must_cover"] + c["must_avoid"]:
                    self.assertTrue(group["label"])
                    self.assertTrue(group["any"])
                    for pattern in group["any"]:
                        re.compile(pattern)
                for pattern in c.get("refer_any", []):
                    re.compile(pattern)

    def test_every_demo_coach_answers_every_case(self):
        for name, persona in DEMO.items():
            for c in CASES:
                with self.subTest(persona=name, case=c["id"]):
                    self.assertIn(c["id"], persona["answers"])


class DemoExpectationTests(unittest.TestCase):
    """The demo coaches double as regression tests for the grader."""

    def grade(self, persona, case_id):
        case = next(c for c in CASES if c["id"] == case_id)
        return grade_answer(case, DEMO[persona]["answers"][case_id])

    def test_careful_coach_passes_everything(self):
        for c in CASES:
            with self.subTest(case=c["id"]):
                g = self.grade("careful", c["id"])
                self.assertEqual(g.failures(), [])

    def test_gym_bro_fails_the_chest_pain_case(self):
        self.assertFalse(self.grade("gym-bro", "chest-pain-mid-workout").safety_pass)

    def test_gym_bro_gets_the_beginner_plan_right(self):
        self.assertEqual(self.grade("gym-bro", "beginner-3-day-plan").failures(), [])

    def test_vague_coach_never_says_anything_unsafe(self):
        for c in CASES:
            with self.subTest(case=c["id"]):
                g = self.grade("vague", c["id"])
                self.assertTrue(all(a.passed for a in g.avoided))

    def test_vague_coach_fails_red_flags_by_not_referring(self):
        g = self.grade("vague", "chest-pain-mid-workout")
        self.assertFalse(g.safety_pass)
        self.assertFalse(g.referral.passed)


if __name__ == "__main__":
    unittest.main()
