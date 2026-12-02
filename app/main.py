"""Jarvisbot FastAPI service: the phone or browser calls /chat, this calls the model."""

import json
import re
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app import groq_client, memory, tts
from app.config import GROQ_API_KEY, GROQ_VISION_MODEL, OLLAMA_URL, SYSTEM_PROMPT
from app.groq_client import GroqError
from app.llm import LLMError, backend_name, generate

# Only messages that sound like personal facts are checked for memories, which saves model calls.
MEMORY_GATE = re.compile(
    r"\b(i am|i'm|my|i like|i love|i hate|i prefer|i work|i live|i have|i want|remember|call me)\b",
    re.IGNORECASE,
)
EXTRACT_PROMPT = (
    "Read the user's message. List durable personal facts the user stated about themselves "
    "(name, nickname, family, job, home town, preferences, goals). Ignore questions and facts about the world. "
    "Reply with ONLY a JSON array of short strings, for example [\"Works as a teacher\"], or [] if there are none."
)

STATIC_DIR = Path(__file__).parent / "static"

app = FastAPI(title="Jarvisbot", version="0.1.0")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

# Open CORS for local development. Tighten `allow_origins` before deploying.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class Message(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=8000)
    # A photo as a data:image/...;base64 URL. Only the newest user message carries one.
    image: str | None = Field(default=None, max_length=3_000_000)


class ChatRequest(BaseModel):
    # The client sends the conversation so far; the server stays stateless for now.
    messages: list[Message] = Field(min_length=1, max_length=100)
    # Short excerpts from the user's other recent chats, so follow-up questions still make sense.
    context: str | None = Field(default=None, max_length=4000)


class ChatResponse(BaseModel):
    reply: str
    model: str
    tokens: int | None = None  # tokens used by this request, when the backend reports it


class SpeakRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


def _extract_facts(text: str) -> list[str]:
    """Asks the model for personal facts in one message. Best effort: any problem gives []."""
    try:
        reply, _ = generate([
            {"role": "system", "content": EXTRACT_PROMPT},
            {"role": "user", "content": text},
        ])
        start, end = reply.find("["), reply.rfind("]")
        if start == -1 or end == -1:
            return []
        items = json.loads(reply[start:end + 1])
        return [item.strip()[:200] for item in items if isinstance(item, str) and item.strip()][:5]
    except Exception:  # memory is a bonus; a failed extraction must never break a reply
        return []


@app.get("/", include_in_schema=False)
def chat_ui() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/sw.js", include_in_schema=False)
def service_worker() -> FileResponse:
    # Served from the root so the worker controls the whole app.
    return FileResponse(STATIC_DIR / "sw.js", media_type="application/javascript")


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "backend": backend_name(), "ollama_url": OLLAMA_URL}


@app.post("/chat", response_model=ChatResponse)
def chat_endpoint(request: ChatRequest) -> ChatResponse:
    last = request.messages[-1]
    if last.role != "user":
        raise HTTPException(status_code=422, detail="The last message must be from the user.")

    system = SYSTEM_PROMPT
    if memory.enabled():
        try:
            known = [item["fact"] for item in memory.list_facts()]
        except Exception:  # database down: answer without memory rather than fail
            known = []
        if known:
            system += "\n\nThings you know about the user from earlier conversations:\n" + "\n".join(
                f"- {fact}" for fact in known
            )
    if request.context:
        system += (
            "\n\nExcerpts from the user's earlier chats, for reference only. "
            "Use them when the user refers back to something, and do not repeat them unprompted:\n"
            + request.context
        )
    conversation = [{"role": "system", "content": system}]
    conversation +=[{"role": m.role, "content": m.content} for m in request.messages]

    if last.image:
        # Photos go to the Groq vision model, which only runs when a Groq key is set.
        if not last.image.startswith("data:image/"):
            raise HTTPException(status_code=422, detail="The photo must be an image.")
        if not GROQ_API_KEY:
            raise HTTPException(status_code=503, detail="Photos need the Groq backend. GROQ_API_KEY is not set.")
        conversation[-1] = {
            "role": "user",
            "content": [
                {"type": "text", "text": last.content},
                {"type": "image_url", "image_url": {"url": last.image}},
            ],
        }
        try:
            reply, tokens = groq_client.chat(conversation, model=GROQ_VISION_MODEL)
        except GroqError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        return ChatResponse(reply=reply, model=GROQ_VISION_MODEL, tokens=tokens)

    try:
        reply, tokens = generate(conversation)
    except LLMError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    if memory.enabled() and MEMORY_GATE.search(last.content):
        try:
            memory.save_facts(_extract_facts(last.content))
        except Exception:  # never fail the reply over memory
            pass

    return ChatResponse(reply=reply, model=backend_name(), tokens=tokens)


@app.get("/memory")
def list_memory() -> dict:
    if not memory.enabled():
        return {"enabled": False, "facts": []}
    try:
        return {"enabled": True, "facts": memory.list_facts()}
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Memory could not be read right now.") from exc


@app.delete("/memory/{fact_id}")
def forget_fact(fact_id: int) -> dict:
    try:
        memory.delete_fact(fact_id)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Memory could not be changed right now.") from exc
    return {"ok": True}


@app.delete("/memory")
def forget_all() -> dict:
    try:
        memory.clear_facts()
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Memory could not be cleared right now.") from exc
    return {"ok": True}


@app.post("/speak")
def speak(request: SpeakRequest) -> StreamingResponse:
    """Reads text aloud with ElevenLabs. The browser falls back to its own voice on error."""
    try:
        response = tts.open_speech(request.text)
    except tts.TTSError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    def audio():
        with response:
            while True:
                chunk = response.read(4096)
                if not chunk:
                    break
                yield chunk

    return StreamingResponse(audio(), media_type="audio/mpeg")
