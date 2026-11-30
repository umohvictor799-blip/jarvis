"""Minimal client for the Ollama chat API.

Uses only the standard library so there is one less dependency to break.
"""

import json
import urllib.error
import urllib.request

from app.config import OLLAMA_TIMEOUT, OLLAMA_URL


class OllamaError(RuntimeError):
    """Raised when Ollama is unreachable or returns an error."""


def chat(model: str, messages: list[dict]) -> str:
    """Send a conversation to Ollama and return the assistant's reply text.

    `messages` is a list of {"role": "system" | "user" | "assistant", "content": str}.
    """
    payload = json.dumps(
        {"model": model, "messages": messages, "stream": False}
    ).encode("utf-8")

    request = urllib.request.Request(
        f"{OLLAMA_URL.rstrip('/')}/api/chat",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with urllib.request.urlopen(request, timeout=OLLAMA_TIMEOUT) as response:
            body = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise OllamaError(f"Ollama returned HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise OllamaError(
            f"Could not reach Ollama at {OLLAMA_URL}. Is it running? ({exc.reason})"
        ) from exc

    try:
        return body["message"]["content"]
    except (KeyError, TypeError) as exc:
        raise OllamaError(f"Unexpected response from Ollama: {body!r}") from exc
