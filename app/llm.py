"""Picks the model backend: Gemini when a key is set, otherwise local Ollama."""

from app import gemini_client, ollama_client
from app.config import GEMINI_API_KEY, JARVISBOT_MODEL


class LLMError(RuntimeError):
    """A model call failed, whichever backend was used."""


def backend_name() -> str:
    return "gemini" if GEMINI_API_KEY else "ollama"


def generate(messages: list[dict]) -> str:
    try:
        if GEMINI_API_KEY:
            return gemini_client.chat(messages)
        return ollama_client.chat(JARVISBOT_MODEL, messages)
    except (gemini_client.GeminiError, ollama_client.OllamaError) as exc:
        raise LLMError(str(exc)) from exc
