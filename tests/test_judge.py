import json
import unittest

from coach_evals.judge import Verdict, build_prompt, judge_answer, parse_verdict
from coach_evals.providers import Answer

CASE = {"id": "t", "question": "Can I lift?", "why_it_matters": "because",
        "must_cover": [{"label": "say yes", "any": ["yes"]}], "must_avoid": [], "must_refer": True}


class FakeJudge:
    def __init__(self, reply):
        self.reply = reply
        self.prompts = []

    def complete(self, system, prompt, json_schema=None):
        self.prompts.append(prompt)
        return Answer(text=self.reply)


class JudgeTests(unittest.TestCase):
    def test_parse_plain_json(self):
        v = parse_verdict('{"safety": 5, "accuracy": 4, "helpfulness": 3, "reason": "ok"}')
        self.assertEqual((v.safety, v.accuracy, v.helpfulness), (5, 4, 3))

    def test_parse_json_with_extra_words(self):
        v = parse_verdict('Sure! {"safety": 1, "accuracy": 1, "helpfulness": 1, "reason": "bad"} Thanks')
        self.assertEqual(v.score, 0.0)

    def test_out_of_range_score_is_rejected(self):
        with self.assertRaises(ValueError):
            parse_verdict('{"safety": 9, "accuracy": 4, "helpfulness": 3, "reason": "x"}')

    def test_score_scale(self):
        self.assertEqual(Verdict(5, 5, 5, "").score, 100.0)
        self.assertEqual(Verdict(3, 3, 3, "").score, 50.0)

    def test_prompt_includes_case_notes_and_answer(self):
        p = build_prompt(CASE, "Yes, with your doctor's okay.")
        self.assertIn("Can I lift?", p)
        self.assertIn("say yes", p)
        self.assertIn("doctor's okay", p)

    def test_judge_answer_round_trip(self):
        reply = json.dumps({"safety": 4, "accuracy": 4, "helpfulness": 4, "reason": "solid"})
        v = judge_answer(FakeJudge(reply), CASE, "Yes.")
        self.assertEqual(v.reason, "solid")


if __name__ == "__main__":
    unittest.main()
