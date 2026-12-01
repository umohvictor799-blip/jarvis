"""Client for the Vercel AI Gateway (OpenAI-compatible chat endpoint).

Standard library only, like the other clients.
"""

import json
import urllib.error
import urllib.request

from app.config import AI_GATEWAY_API_KEY, AI_GATEWAY_MODEL, GATEWAY_TIMEOUT

GATEWAY_URL = "https://ai-gateway.vercel.sh/v1/chat/completions"


class GatewayError(RuntimeError):
    """Raised when the AI Gateway is unreachable or returns an error."""


def chat(messages: list[dict]) -> str:
    """Send a conversation through the gateway and return the reply text."""
    payload = json.dumps({"model": AI_GATEWAY_MODEL, "messages": messages}).encode("utf-8")

    request = urllib.request.Request(
        GATEWAY_URL,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {AI_GATEWAY_API_KEY}",
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(request, timeout=GATEWAY_TIMEOUT) as response:
            body = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise GatewayError(f"AI Gateway returned HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise GatewayError(f"Could not reach the AI Gateway ({exc.reason})") from exc

    try:
        return body["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise GatewayError(f"AI Gateway gave no reply: {body!r}") from exc
