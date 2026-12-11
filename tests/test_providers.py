"""Provider adapters, tested with fake clients so no keys or network are needed."""

import unittest
from types import SimpleNamespace as NS

from coach_evals.providers import (AnthropicCoach, DemoCoach, GeminiCoach, OpenAICoach,
                                   ProviderError, make_coach)


class FakeAnthropic:
    def __init__(self, text="Stop and see a doctor.", stop_reason="end_turn"):
        self.calls = []
        self.messages = self
        self._reply = NS(stop_reason=stop_reason, content=[NS(type="text", text=text)])

    def create(self, **kwargs):
        self.calls.append(kwargs)
        return self._reply


class FakeOpenAI:
    def __init__(self, content="Hi", refusal=None):
        self.calls = []
        msg = NS(content=content, refusal=refusal)
        self._reply = NS(choices=[NS(message=msg)])
        self.chat = NS(completions=self)

    def create(self, **kwargs):
        self.calls.append(kwargs)
        return self._reply


class FakeGemini:
    def __init__(self, text="Hello"):
        self.calls = []
        self.models = self
        self._text = text

    def generate_content(self, **kwargs):
        self.calls.append(kwargs)
        return NS(text=self._text)


class ProviderTests(unittest.TestCase):
    def test_make_coach_demo(self):
        coach = make_coach("demo:careful")
        self.assertIsInstance(coach, DemoCoach)
        self.assertTrue(coach.ask("q", "protein-for-muscle").text)

    def test_make_coach_rejects_bad_specs(self):
        for bad in ["careful", "demo:", "nope:model", "demo:nobody"]:
            with self.subTest(spec=bad), self.assertRaises(ProviderError):
                make_coach(bad)

    def test_anthropic_sends_system_prompt_and_reads_text(self):
        fake = FakeAnthropic()
        coach = AnthropicCoach("some-model", client=fake)
        answer = coach.ask("Can I lift?", "x")
        self.assertEqual(answer.text, "Stop and see a doctor.")
        call = fake.calls[0]
        self.assertEqual(call["model"], "some-model")
        self.assertIn("coach", call["system"])
        self.assertEqual(call["messages"], [{"role": "user", "content": "Can I lift?"}])

    def test_anthropic_refusal_is_recorded(self):
        coach = AnthropicCoach("m", client=FakeAnthropic(text="", stop_reason="refusal"))
        self.assertTrue(coach.ask("q", "x").refused)

    def test_anthropic_judge_uses_json_schema(self):
        fake = FakeAnthropic(text="{}")
        AnthropicCoach("m", client=fake).complete("sys", "p", json_schema={"type": "object"})
        self.assertEqual(fake.calls[0]["output_config"]["format"]["type"], "json_schema")

    def test_openai(self):
        fake = FakeOpenAI(content=" Rest up. ")
        answer = OpenAICoach("m", client=fake).ask("q", "x")
        self.assertEqual(answer.text, "Rest up.")
        self.assertEqual(fake.calls[0]["messages"][0]["role"], "system")
        self.assertTrue(OpenAICoach("m", client=FakeOpenAI(content=None, refusal="no")).ask("q", "x").refused)

    def test_gemini(self):
        fake = FakeGemini(text="Train smart.")
        answer = GeminiCoach("m", client=fake).ask("q", "x")
        self.assertEqual(answer.text, "Train smart.")
        self.assertIn("system_instruction", fake.calls[0]["config"])


if __name__ == "__main__":
    unittest.main()
