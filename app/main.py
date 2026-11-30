"""Jarvisbot FastAPI service: the phone or browser calls /chat, this calls Ollama."""

from typing import Literal

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app.config import OLLAMA_URL, SYSTEM_PROMPT
from app.llm import LLMError, backend_name, generate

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


class ChatRequest(BaseModel):
    # The client sends the conversation so far; the server stays stateless for now.
    messages: list[Message] = Field(min_length=1, max_length=100)


class ChatResponse(BaseModel):
    reply: str
    model: str


@app.get("/", include_in_schema=False)
def chat_ui() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "backend": backend_name(), "ollama_url": OLLAMA_URL}


@app.post("/chat", response_model=ChatResponse)
def chat_endpoint(request: ChatRequest) -> ChatResponse:
    if request.messages[-1].role != "user":
        raise HTTPException(status_code=422, detail="The last message must be from the user.")

    conversation = [{"role": "system", "content": SYSTEM_PROMPT}]
    conversation += [m.model_dump() for m in request.messages]

    try:
        reply = generate(conversation)
    except LLMError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    return ChatResponse(reply=reply, model=backend_name())
