"""Client for Google's Gemini API, which has a free tier.

Standard library only, like the Ollama client.
"""

import json
import urllib.error
import urllib.request

from app.config import GEMINI_API_KEY, GEMINI_MODEL, OLLAMA_TIMEOUT


class GeminiError(RuntimeError):
    """Raised when the Gemini API is unreachable or returns an error."""


API_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"


def chat(messages: list[dict]) -> str:
    """Send a conversation to Gemini and return the reply text.

    `messages` uses the same shape as the Ollama client: system, user and assistant roles.
    """
    system_parts = [{"text": m["content"]} for m in messages if m["role"] == "system"]

    # Gemini calls the assistant role "model".
    contents = [
        {
            "role": "model" if m["role"] == "assistant" else "user",
            "parts": [{"text": m["content"]}],
        }
        for m in messages
        if m["role"] != "system"
    ]

    payload = {"contents": contents}
    if system_parts:
        payload["systemInstruction"] = {"parts": system_parts}

    request = urllib.request.Request(
        API_URL.format(model=GEMINI_MODEL),
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": GEMINI_API_KEY,
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(request, timeout=OLLAMA_TIMEOUT) as response:
            body = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise GeminiError(f"Gemini returned HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise GeminiError(f"Could not reach Gemini ({exc.reason})") from exc

    try:
        parts = body["candidates"][0]["content"]["parts"]
        return "".join(part.get("text", "") for part in parts)
    except (KeyError, IndexError, TypeError) as exc:
        # Usually a safety block: the response has no candidate text.
        raise GeminiError(f"Gemini gave no reply: {body!r}") from exc
