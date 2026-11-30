"""Runtime settings, read from environment variables with safe local defaults."""

import os

# Gemini (free tier). When this key is set, Jarvisbot uses Gemini instead of Ollama.
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "")
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")

# Where the Ollama server is listening (default install location).
OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://localhost:11434")

# The local model Jarvisbot answers with. Pull it first: `ollama pull <name>`.
JARVISBOT_MODEL = os.environ.get("JARVISBOT_MODEL", "llama3.2")

# Seconds to wait for Ollama before giving up.
OLLAMA_TIMEOUT = float(os.environ.get("OLLAMA_TIMEOUT", "120"))

# System prompt that sets Jarvisbot's behaviour. Edit freely.
SYSTEM_PROMPT = os.environ.get(
    "JARVISBOT_SYSTEM_PROMPT",
    "You are Jarvisbot, a helpful personal AI assistant. "
    "Be clear, concise and honest. If you are unsure, say so.",
)
