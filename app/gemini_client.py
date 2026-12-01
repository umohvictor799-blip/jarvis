"""Client for Google's Gemini API, which has a free tier.

Standard library only, like the Ollama client.
"""

import json
import time
import urllib.error
import urllib.request

from app.config import GEMINI_API_KEY, GEMINI_MODEL

# Retry briefly when Google is busy. Kept short so the whole request
# stays under the Vercel function limit (60 seconds).
ATTEMPTS = 3
PER_ATTEMPT_TIMEOUT = 15
RETRY_DELAYS = (2, 4)
RETRYABLE_CODES = {429, 500, 502, 503, 504}


class GeminiError(RuntimeError):
    """Raised when the Gemini API is unreachable or returns an error."""


API_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"


def _build_payload(messages: list[dict]) -> dict:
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
    return payload


def _send_once(payload: dict) -> dict:
    request = urllib.request.Request(
        API_URL.format(model=GEMINI_MODEL),
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": GEMINI_API_KEY,
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=PER_ATTEMPT_TIMEOUT) as response:
        return json.loads(response.read().decode("utf-8"))


def chat(messages: list[dict]) -> str:
    """Send a conversation to Gemini and return the reply text.

    `messages` uses the same shape as the Ollama client: system, user and assistant roles.
    """
    payload = _build_payload(messages)
    body = None
    last_error = None

    for attempt in range(ATTEMPTS):
        try:
            body = _send_once(payload)
            break
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            last_error = GeminiError(f"Gemini returned HTTP {exc.code}: {detail}")
            if exc.code not in RETRYABLE_CODES:
                raise last_error from exc
        except (urllib.error.URLError, TimeoutError) as exc:
            last_error = GeminiError(f"Could not reach Gemini ({getattr(exc, 'reason', exc)})")

        if attempt < len(RETRY_DELAYS):
            time.sleep(RETRY_DELAYS[attempt])

    if body is None:
        raise last_error

    try:
        parts = body["candidates"][0]["content"]["parts"]
        return "".join(part.get("text", "") for part in parts)
    except (KeyError, IndexError, TypeError) as exc:
        # Usually a safety block: the response has no candidate text.
        raise GeminiError(f"Gemini gave no reply: {body!r}") from exc
