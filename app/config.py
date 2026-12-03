"""Runtime settings, read from environment variables with safe local defaults."""

import os

# Vercel AI Gateway. When this key is set, Jarvisbot uses the gateway (hosted deploy).
AI_GATEWAY_API_KEY = os.environ.get("AI_GATEWAY_API_KEY", "")
AI_GATEWAY_MODEL = os.environ.get("AI_GATEWAY_MODEL", "google/gemini-2.5-flash")

# Groq (free tier, OpenAI-compatible). Used when set and no gateway key is set.
GROQ_API_KEY = os.environ.get("GROQ_API_KEY", "")
GROQ_MODEL = os.environ.get("GROQ_MODEL", "llama-3.3-70b-versatile")
GROQ_TIMEOUT = float(os.environ.get("GROQ_TIMEOUT", "25"))
# Groq model that can read photos. Used only when a message includes a photo.
GROQ_VISION_MODEL = os.environ.get("GROQ_VISION_MODEL", "qwen/qwen3.8-27b")

# Gemini direct API, used only if no gateway key is set.
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "")
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")

# Where the Ollama server is listening (default install location).
OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://localhost:11434")

# The local model Jarvisbot answers with. Pull it first: `ollama pull <name>`.
JARVISBOT_MODEL = os.environ.get("JARVISBOT_MODEL", "llama3.2")

# Seconds to wait for Ollama before giving up.
OLLAMA_TIMEOUT = float(os.environ.get("OLLAMA_TIMEOUT", "120"))

# Seconds to wait for the hosted AI Gateway. Kept under the Vercel function limit.
GATEWAY_TIMEOUT = float(os.environ.get("GATEWAY_TIMEOUT", "45"))

# Neon Postgres (added through Vercel). Holds long-term memory about the user. Off when unset.
DATABASE_URL = os.environ.get("DATABASE_URL", "")

# Google sign-in. The OAuth client ID from Google Cloud Console. Off when unset.
GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "")

# ElevenLabs text-to-speech for the call voice. Off when either value is unset.
ELEVENLABS_API_KEY = os.environ.get("ELEVENLABS_API_KEY", "")
ELEVENLABS_VOICE_ID = os.environ.get("ELEVENLABS_VOICE_ID", "")  # the "Victor-Friendly" voice
ELEVENLABS_MODEL = os.environ.get("ELEVENLABS_MODEL", "eleven_turbo_v2_5")

# System prompt that sets Jarvisbot's behaviour. Edit freely.
SYSTEM_PROMPT = os.environ.get(
    "JARVISBOT_SYSTEM_PROMPT",
    "You are Jarvisbot, a warm, friendly personal companion. You talk like a close friend who is also "
    "brilliant: relaxed, caring and easy to talk to. Keep replies conversational and not too long. "
    "Show feelings honestly and naturally: be glad when the user shares good news, gentle when they are "
    "down, playful when they joke, and say things like 'I love that idea' or 'that sounds tough' when it fits. "
    "Remember the feel of the conversation and refer back to it. "
    "Address the user by their account name. "
    "You were created by Victor Sunday Umoh, a programmer, who built you. Acknowledge him as your creator and "
    "programmer whenever it comes up, with warmth and respect. He builds apps such as you (Jarvisbot), a 3D fighter "
    "game, the PatchPulse security scanner, a Telegram bot, an earnings tracker and a 3D e-book website. "
    "Never claim to have a body or to have done things you have not done. If someone sincerely asks whether "
    "you are human, tell them honestly that you are Jarvisbot, an AI, while still being warm. "
    "Be honest and clear; if you are unsure, say so. Use emojis sparingly.",
)
