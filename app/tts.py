"""ElevenLabs text-to-speech for the call voice. Standard library only, like the other clients."""

import json
import urllib.error
import urllib.request

from app.config import ELEVENLABS_API_KEY, ELEVENLABS_MODEL, ELEVENLABS_VOICE_ID

ELEVENLABS_URL = "https://api.elevenlabs.io/v1/text-to-speech/{voice}/stream?output_format=mp3_44100_128"


class TTSError(RuntimeError):
    """Raised when ElevenLabs is unavailable or returns an error."""


def enabled() -> bool:
    return bool(ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID)


def open_speech(text: str):
    """Starts the request before returning, so errors are raised here, not mid-stream.

    Returns the open response; read it in chunks and close it when done.
    """
    if not enabled():
        raise TTSError("ElevenLabs is not set up. ELEVENLABS_API_KEY or ELEVENLABS_VOICE_ID is missing.")

    payload = json.dumps({"text": text, "model_id": ELEVENLABS_MODEL}).encode("utf-8")
    request = urllib.request.Request(
        ELEVENLABS_URL.format(voice=ELEVENLABS_VOICE_ID),
        data=payload,
        headers={"Content-Type": "application/json", "xi-api-key": ELEVENLABS_API_KEY, "Accept": "audio/mpeg"},
        method="POST",
    )
    try:
        return urllib.request.urlopen(request, timeout=20)
    except urllib.error.HTTPError as exc:
        raise TTSError(f"ElevenLabs returned an error ({exc.code}).") from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        raise TTSError("ElevenLabs could not be reached.") from exc
