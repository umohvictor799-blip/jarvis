"""Picks the model backend: Vercel AI Gateway, then Groq, then Gemini, then local Ollama."""

from app import gateway_client, gemini_client, groq_client, ollama_client
from app.config import AI_GATEWAY_API_KEY, GEMINI_API_KEY, GROQ_API_KEY, JARVISBOT_MODEL


class LLMError(RuntimeError):
    """A model call failed, whichever backend was used."""


def backend_name() -> str:
    if AI_GATEWAY_API_KEY:
        return "ai-gateway"
    if GROQ_API_KEY:
        return "groq"
    if GEMINI_API_KEY:
        return "gemini"
    return "ollama"


def generate(messages: list[dict]) -> tuple[str, int | None]:
    """Return (reply text, tokens used or None when the backend does not report it)."""
    try:
        if AI_GATEWAY_API_KEY:
            return gateway_client.chat(messages), None
        if GROQ_API_KEY:
            return groq_client.chat(messages)
        if GEMINI_API_KEY:
            return gemini_client.chat(messages), None
        return ollama_client.chat(JARVISBOT_MODEL, messages), None
    except (
        gateway_client.GatewayError,
        groq_client.GroqError,
        gemini_client.GeminiError,
        ollama_client.OllamaError,
    ) as exc:
        raise LLMError(str(exc)) from exc
