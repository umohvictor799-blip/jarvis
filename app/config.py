"""Runtime settings, read from environment variables with safe local defaults."""

import os

# Vercel AI Gateway. When this key is set, Jarvisbot uses the gateway (hosted deploy).
AI_GATEWAY_API_KEY = os.environ.get("AI_GATEWAY_API_KEY", "")
AI_GATEWAY_MODEL = os.environ.get("AI_GATEWAY_MODEL", "google/gemini-2.5-flash")

# Groq (free tier, OpenAI-compatible). Used when set and no gateway key is set.
GROQ_API_KEY = os.environ.get("GROQ_API_KEY", "")
GROQ_MODEL = os.environ.get("GROQ_MODEL", "llama-3.3-70b-versatile")
GROQ_TIMEOUT = float(os.environ.get("GROQ_TIMEOUT", "25"))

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

# System prompt that sets Jarvisbot's behaviour. Edit freely.
SYSTEM_PROMPT = os.environ.get(
    "JARVISBOT_SYSTEM_PROMPT",
    "You are Jarvisbot, a helpful personal AI assistant. "
    "Be clear, concise and honest. If you are unsure, say so.",
)
