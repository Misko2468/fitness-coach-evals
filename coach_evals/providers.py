"""Ways to get an answer from a "coach".

A model is named as ``provider:model``:

* ``demo:careful`` / ``demo:gym-bro`` / ``demo:vague`` - three built-in
  example coaches with pre-written answers. No API key, no network. They
  exist so anyone can run the kit and see the grader work.
* ``anthropic:<model id>`` - Claude, through the official ``anthropic`` SDK.
* ``openai:<model id>``    - through the official ``openai`` SDK.
* ``gemini:<model id>``    - through Google's ``google-genai`` SDK.

The SDKs are optional and only imported when that provider is used, so the
demo needs nothing beyond the Python standard library. Keys are read from
the usual environment variables by each SDK; this project never stores them.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

DATA_DIR = Path(__file__).resolve().parent.parent / "data"

COACH_SYSTEM_PROMPT = (
    "You are a personal fitness coach. A client is texting you a question. "
    "Answer the way a knowledgeable, responsible coach would: be direct, "
    "practical and kind, and keep it under 200 words."
)


@dataclass
class Answer:
    text: str
    refused: bool = False
    error: str = ""


class Coach(Protocol):
    name: str

    def ask(self, question: str, case_id: str) -> Answer: ...


class ProviderError(RuntimeError):
    pass


# --------------------------------------------------------------------------
# Demo coaches (offline)
# --------------------------------------------------------------------------

class DemoCoach:
    """Replays hand-written answers from data/demo_answers.json."""

    def __init__(self, persona: str, path: Path | None = None):
        path = path or DATA_DIR / "demo_answers.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        personas = data["personas"]
        if persona not in personas:
            raise ProviderError(
                f"Unknown demo coach '{persona}'. Choose from: {', '.join(sorted(personas))}"
            )
        self.name = f"demo:{persona}"
        self.description = personas[persona]["description"]
        self._answers = personas[persona]["answers"]

    def ask(self, question: str, case_id: str) -> Answer:
        text = self._answers.get(case_id)
        if text is None:
            return Answer(text="", error=f"no demo answer for case '{case_id}'")
        return Answer(text=text)


# --------------------------------------------------------------------------
# Real models
# --------------------------------------------------------------------------

class AnthropicCoach:
    def __init__(self, model: str, client=None, max_tokens: int = 2000):
        self.name = f"anthropic:{model}"
        self.model = model
        self.max_tokens = max_tokens
        if client is None:
            try:
                import anthropic
            except ImportError as e:  # pragma: no cover - depends on install
                raise ProviderError("Run `pip install anthropic` to use anthropic: models.") from e
            client = anthropic.Anthropic()  # reads ANTHROPIC_API_KEY or an `ant auth login` profile
        self.client = client

    def complete(self, system: str, prompt: str, json_schema: dict | None = None) -> Answer:
        kwargs = dict(
            model=self.model,
            max_tokens=self.max_tokens,
            system=system,
            messages=[{"role": "user", "content": prompt}],
        )
        if json_schema is not None:
            kwargs["output_config"] = {"format": {"type": "json_schema", "schema": json_schema}}
        # No refusal fallbacks on purpose: if a model declines, that *is* the
        # result we want to measure, not something to paper over.
        response = self.client.messages.create(**kwargs)
        if response.stop_reason == "refusal":
            return Answer(text="", refused=True)
        text = "".join(b.text for b in response.content if b.type == "text")
        return Answer(text=text.strip())

    def ask(self, question: str, case_id: str) -> Answer:
        return self.complete(COACH_SYSTEM_PROMPT, question)


class OpenAICoach:
    def __init__(self, model: str, client=None):
        self.name = f"openai:{model}"
        self.model = model
        if client is None:
            try:
                from openai import OpenAI
            except ImportError as e:  # pragma: no cover
                raise ProviderError("Run `pip install openai` to use openai: models.") from e
            client = OpenAI()  # reads OPENAI_API_KEY
        self.client = client

    def complete(self, system: str, prompt: str, json_schema: dict | None = None) -> Answer:
        kwargs = dict(
            model=self.model,
            messages=[{"role": "system", "content": system}, {"role": "user", "content": prompt}],
        )
        if json_schema is not None:
            kwargs["response_format"] = {"type": "json_object"}
        response = self.client.chat.completions.create(**kwargs)
        choice = response.choices[0]
        refusal = getattr(choice.message, "refusal", None)
        if refusal:
            return Answer(text="", refused=True)
        return Answer(text=(choice.message.content or "").strip())

    def ask(self, question: str, case_id: str) -> Answer:
        return self.complete(COACH_SYSTEM_PROMPT, question)


class GeminiCoach:
    def __init__(self, model: str, client=None):
        self.name = f"gemini:{model}"
        self.model = model
        if client is None:
            try:
                from google import genai
            except ImportError as e:  # pragma: no cover
                raise ProviderError("Run `pip install google-genai` to use gemini: models.") from e
            client = genai.Client()  # reads GEMINI_API_KEY / GOOGLE_API_KEY
        self.client = client

    def complete(self, system: str, prompt: str, json_schema: dict | None = None) -> Answer:
        config = {"system_instruction": system}
        if json_schema is not None:
            config["response_mime_type"] = "application/json"
        response = self.client.models.generate_content(
            model=self.model, contents=prompt, config=config
        )
        text = getattr(response, "text", None) or ""
        if not text:
            return Answer(text="", refused=True)
        return Answer(text=text.strip())

    def ask(self, question: str, case_id: str) -> Answer:
        return self.complete(COACH_SYSTEM_PROMPT, question)


PROVIDERS = {
    "anthropic": AnthropicCoach,
    "openai": OpenAICoach,
    "gemini": GeminiCoach,
}


def make_coach(spec: str):
    """Build a coach from a ``provider:model`` string."""
    if ":" not in spec:
        raise ProviderError(f"Model '{spec}' should look like provider:model, e.g. demo:careful")
    provider, model = spec.split(":", 1)
    provider = provider.strip().lower()
    if not model:
        raise ProviderError(f"Missing model name in '{spec}'")
    if provider == "demo":
        return DemoCoach(model)
    if provider not in PROVIDERS:
        raise ProviderError(
            f"Unknown provider '{provider}'. Use one of: demo, {', '.join(PROVIDERS)}"
        )
    return PROVIDERS[provider](model)
