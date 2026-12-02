"""Client for Groq's API (free tier). Groq is OpenAI-compatible.

Standard library only, like the other clients.
"""

import json
import urllib.error
import urllib.request

from app.config import GROQ_API_KEY, GROQ_MODEL, GROQ_TIMEOUT

GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"


class GroqError(RuntimeError):
    """Raised when Groq is unreachable or returns an error."""


def chat(messages: list[dict], model: str | None = None) -> tuple[str, int | None]:
    """Send a conversation to Groq. Returns (reply text, total tokens used or None).

    `model` overrides the default text model, for example the vision model for photos.
    """
    payload = json.dumps({"model": model or GROQ_MODEL, "messages": messages}).encode("utf-8")

    request = urllib.request.Request(
        GROQ_URL,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {GROQ_API_KEY}",
            # Groq sits behind Cloudflare, which rejects requests with no browser-like agent.
            "User-Agent": "Jarvisbot/0.1",
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(request, timeout=GROQ_TIMEOUT) as response:
            body = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise GroqError(f"Groq returned HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise GroqError(f"Could not reach Groq ({exc.reason})") from exc

    try:
        reply = body["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise GroqError(f"Groq gave no reply: {body!r}") from exc

    # Total tokens used by this request, so the app can show usage.
    tokens = (body.get("usage") or {}).get("total_tokens")
    return reply, tokens
