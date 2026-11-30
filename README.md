# Jarvisbot

Step 1 of the personal assistant: a text chat brain. Ollama runs the model, and a FastAPI service exposes it to your phone or browser.

## Setup

1. Install Ollama from https://ollama.com and pull a model:

   ```
   ollama pull llama3.2
   ```

2. Install the Python dependencies:

   ```
   cd jarvis
   python -m venv .venv
   source .venv/bin/activate      # Windows: .venv\Scripts\activate
   pip install -r requirements.txt
   ```

3. Start the service:

   ```
   uvicorn app.main:app --host 0.0.0.0 --port 8000
   ```

   `--host 0.0.0.0` lets your phone on the same Wi-Fi reach it.

## Configuration (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `OLLAMA_URL` | `http://localhost:11434` | Ollama server address |
| `JARVISBOT_MODEL` | `llama3.2` | Model to answer with |
| `OLLAMA_TIMEOUT` | `120` | Seconds to wait for Ollama |
| `JARVISBOT_SYSTEM_PROMPT` | Jarvisbot persona | Overrides the system prompt |

## API

- `GET /health`: confirms the service is up and which model it uses.
- `POST /chat`: send the conversation so far.

  ```json
  {"messages": [{"role": "user", "content": "Hello Jarvisbot"}]}
  ```

  Response:

  ```json
  {"reply": "...", "model": "llama3.2"}
  ```

  To continue a conversation, append the reply as an `assistant` message and add the next `user` message.

Interactive docs are at http://localhost:8000/docs.

## Chat app

Open http://localhost:8000 in a browser (or http://<your-computer-ip>:8000 on your phone). It is a WhatsApp-style chat with:

- Chat list with search, last-message previews and times
- New chat, rename, clear messages, delete chat, and export as a .txt file
- Message bubbles with timestamps, a typing indicator, and sent/read ticks
- Copy message on hover, and a retry button when a message fails
- Light and dark themes, and a single-column layout on phones
- Enter sends, Shift+Enter adds a new line

Chats are saved in the browser's local storage, so they stay on the device you used. Clearing site data erases them. Server-side memory is step 2.

## Next steps

- Memory: save conversations so follow-up questions work across sessions.
- Voice: Vosk speech-to-text and ElevenLabs text-to-speech.
- Front end: the 3D display and the website.
