"""Zynk FastAPI service: the phone or browser calls /chat, this calls the model."""

import json
import os
import re
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app import accounts, calls, chat_log, db, dom, engage, groupcalls, groq_client, groups, guard, media, memory, presence, push, social, tts
from app.config import GOOGLE_CLIENT_ID, GROQ_API_KEY, GROQ_VISION_MODEL, OLLAMA_URL, SYSTEM_PROMPT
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

app = FastAPI(title="Zynk", version="0.1.0")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

# Only the app's own origins may call the API from a browser. Set ALLOWED_ORIGINS (comma-separated)
# in the server environment to add more, for example http://localhost:8766 while developing.
_DEFAULT_ORIGIN = "https://jarvisbot-umohvictor799-2492.vercel.app,https://localhost"
_ALLOWED_ORIGINS = [o.strip() for o in os.environ.get("ALLOWED_ORIGINS", _DEFAULT_ORIGIN).split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Authorization", "Content-Type"],
    max_age=600,
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    """Headers that stop the app being framed, sniffed or leaking URLs, and limit device access."""
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    response.headers["Permissions-Policy"] = "camera=(self), microphone=(self), geolocation=(self), payment=(), usb=()"
    response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    path = request.url.path
    # The Zynk DOM page has its own inline script; every other page may run only the app's own scripts.
    script_src = "'self' https://accounts.google.com https://maps.googleapis.com https://cdn.jsdelivr.net"
    if path.startswith("/dom"):
        script_src += " 'unsafe-inline'"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        f"script-src {script_src}; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "img-src 'self' data: blob: https:; "
        "media-src 'self' blob: data:; "
        "connect-src 'self' https://accounts.google.com https://*.googleapis.com; "
        "frame-src https://accounts.google.com; "
        "worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; "
        "form-action 'self'; frame-ancestors 'none'"
    )
    if not path.startswith("/static"):
        response.headers["Cache-Control"] = "no-store"  # signed-in data must not be kept by shared caches
    return response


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
    # Which chat this is, so signed-in history can skip it and be saved against it.
    chat_id: str | None = Field(default=None, max_length=64)


class ChatResponse(BaseModel):
    reply: str
    model: str
    tokens: int | None = None  # tokens used by this request, when the backend reports it


class AuthRequest(BaseModel):
    username: str = Field(min_length=3, max_length=60)
    password: str = Field(min_length=1, max_length=200)
    name: str = Field(default="", max_length=40)


class SpeakRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


def _account_from(authorization: str | None) -> dict | None:
    """The signed-in account for this request, or None (guests and anything that is not signed in)."""
    if not authorization or not authorization.startswith("Bearer ") or not db.enabled():
        return None
    try:
        return accounts.for_token(authorization[7:].strip())
    except Exception:  # database trouble: treat as signed out rather than failing the chat
        return None


def _require_account(authorization: str | None) -> dict:
    """The signed-in account, or a 401 only when the token really is unknown.

    A database hiccup is not a sign-out: it answers 503 so the app retries instead of asking
    a signed-in person to sign in again."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Sign in to use this.")
    try:
        account = accounts.for_token(authorization[7:].strip()) if db.enabled() else None
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Reconnecting. Try again in a moment.") from exc
    if not account:
        raise HTTPException(status_code=401, detail="Sign in to use this.")
    return account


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
def chat_endpoint(request: ChatRequest, authorization: str | None = Header(default=None)) -> ChatResponse:
    last = request.messages[-1]
    if last.role != "user":
        raise HTTPException(status_code=422, detail="The last message must be from the user.")

    account = _account_from(authorization)
    system = SYSTEM_PROMPT
    if account:
        system += f"\n\nThe user's name is {account['name']}."
    if account and memory.enabled():
        try:
            known = [item["fact"] for item in memory.list_facts(account["id"])]
        except Exception:  # database down: answer without memory rather than fail
            known = []
        if known:
            system += "\n\nThings you know about the user from earlier conversations:\n" + "\n".join(
                f"- {fact}" for fact in known
            )
    server_history = []
    if account and request.chat_id and db.enabled():
        try:
            server_history = chat_log.recent_elsewhere(account["id"], request.chat_id)
        except Exception:  # history is a bonus; fall back to the excerpts the phone sent
            server_history = []
    if server_history:
        lines = [f"{'User' if role == 'user' else 'zynk_ai'}: {text[:200]}" for role, text in server_history]
        system += (
            "\n\nRecent messages from the user's other chats, for context. Use them when the user "
            "refers back to something, and do not repeat them unprompted:\n" + "\n".join(lines)
        )
    elif request.context:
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

    if account and request.chat_id and db.enabled():
        try:
            chat_log.save_turn(account["id"], request.chat_id, last.content, reply)
        except Exception:  # never fail the reply over history
            pass

    if account and memory.enabled() and MEMORY_GATE.search(last.content):
        try:
            memory.save_facts(account["id"], _extract_facts(last.content))
        except Exception:  # never fail the reply over memory
            pass

    return ChatResponse(reply=reply, model=backend_name(), tokens=tokens)


@app.post("/auth/signup")
def sign_up(request: AuthRequest, http: Request) -> dict:
    if not db.enabled():
        raise HTTPException(status_code=503, detail="Accounts are not set up yet. The database is missing.")
    guard.attempt(counted=[(f"signup:{guard.client_ip(http)}", 15, 60)])
    try:
        account, token = accounts.sign_up(request.username, request.password, request.name)
    except accounts.AccountError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Accounts could not be created right now.") from exc
    dom.record_session(token, http, "signup")
    return {"account": account, "token": token}


@app.post("/auth/signin")
def sign_in(request: AuthRequest, http: Request) -> dict:
    if not db.enabled():
        raise HTTPException(status_code=503, detail="Accounts are not set up yet. The database is missing.")
    username = request.username.strip().lower()
    guard.attempt(
        counted=[(f"signin:{guard.client_ip(http)}", 30, 15)],
        watched=[(f"fail:{username}", 8, 15)],
    )
    try:
        account, token = accounts.sign_in(request.username, request.password)
    except accounts.AccountError as exc:
        guard.failure(f"fail:{username}")
        raise HTTPException(status_code=401, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Sign-in is not available right now.") from exc
    dom.record_session(token, http, "password")
    return {"account": account, "token": token}


class GoogleRequest(BaseModel):
    credential: str = Field(min_length=10, max_length=4000)


@app.get("/auth/config")
def auth_config() -> dict:
    # Public on purpose: the page needs the client ID to draw the Google button.
    return {"google_client_id": GOOGLE_CLIENT_ID}


@app.post("/auth/google")
def sign_in_with_google(request: GoogleRequest, http: Request) -> dict:
    if not db.enabled():
        raise HTTPException(status_code=503, detail="Accounts are not set up yet. The database is missing.")
    guard.attempt(counted=[(f"google:{guard.client_ip(http)}", 30, 15)])
    try:
        account, token = accounts.sign_in_google(request.credential, GOOGLE_CLIENT_ID)
    except accounts.AccountError as exc:
        raise HTTPException(status_code=401, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Google sign-in is not available right now.") from exc
    dom.record_session(token, http, "google")
    return {"account": account, "token": token}


class ResetRequest(BaseModel):
    email: str = Field(min_length=5, max_length=120)


class ResetConfirm(BaseModel):
    email: str = Field(min_length=5, max_length=120)
    code: str = Field(min_length=6, max_length=6)
    password: str = Field(min_length=8, max_length=200)


RESET_SENT = "If an account uses that Gmail address, a 6-digit code is on its way. It works for 10 minutes."


@app.get("/auth/reset/config")
def reset_config() -> dict:
    return {"email_ready": accounts.email_ready()}


@app.post("/auth/reset/request")
def reset_request(request: ResetRequest, http: Request) -> dict:
    if not db.enabled():
        raise HTTPException(status_code=503, detail="Accounts are not set up yet. The database is missing.")
    address = request.email.strip().lower()
    # Each reset email costs money to send, so limit both the sender and the address being targeted.
    guard.attempt(counted=[
        (f"reset:{guard.client_ip(http)}", 10, 15),
        (f"reset-addr:{address}", 3, 60),
    ])
    try:
        accounts.request_reset(request.email)
    except accounts.AccountError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="The reset code could not be sent right now.") from exc
    return {"ok": True, "message": RESET_SENT}


@app.post("/auth/reset/confirm")
def reset_confirm(request: ResetConfirm, http: Request) -> dict:
    if not db.enabled():
        raise HTTPException(status_code=503, detail="Accounts are not set up yet. The database is missing.")
    address = request.email.strip().lower()
    guard.attempt(
        counted=[(f"reset-try:{guard.client_ip(http)}", 30, 15)],
        watched=[(f"fail-reset:{address}", 8, 15)],
    )
    try:
        account, token = accounts.confirm_reset(request.email, request.code, request.password)
    except accounts.AccountError as exc:
        guard.failure(f"fail-reset:{address}")
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="The password could not be reset right now.") from exc
    dom.record_session(token, http, "reset")
    return {"account": account, "token": token}


@app.get("/privacy", include_in_schema=False)
def privacy_page() -> FileResponse:
    return FileResponse(STATIC_DIR / "privacy.html")


@app.get("/dom")
def jarvis_dom_page() -> FileResponse:
    return FileResponse(STATIC_DIR / "dom.html")


@app.get("/dom/api/snapshot")
def jarvis_dom_snapshot(x_dom_key: str | None = Header(default=None)) -> dict:
    dom.check_key(x_dom_key)
    try:
        return dom.snapshot()
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Zynk DOM could not read the database right now.") from exc


@app.get("/auth/me")
def who_am_i(authorization: str | None = Header(default=None)) -> dict:
    return {"account": _require_account(authorization)}


@app.post("/auth/signout")
def sign_out(authorization: str | None = Header(default=None)) -> dict:
    if authorization and authorization.startswith("Bearer "):
        try:
            accounts.sign_out(authorization[7:].strip())
        except Exception:
            pass
    return {"ok": True}


class DeleteAccountRequest(BaseModel):
    confirm: str = Field(max_length=20)


@app.delete("/me")
def delete_my_account(request: DeleteAccountRequest, authorization: str | None = Header(default=None)) -> dict:
    """Deletes the signed-in account and its data. The person must type DELETE to confirm."""
    account = _require_account(authorization)
    if request.confirm.strip() != "DELETE":
        raise HTTPException(status_code=400, detail="Type DELETE to confirm.")
    try:
        accounts.delete_account(account["id"])
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Your account could not be deleted right now. Try again.") from exc
    return {"ok": True}


@app.get("/memory")
def list_memory(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    try:
        return {"enabled": memory.enabled(), "facts": memory.list_facts(account["id"])}
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Memory could not be read right now.") from exc


@app.delete("/history")
def forget_history(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    try:
        chat_log.clear(account["id"])
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Chat history could not be cleared right now.") from exc
    return {"ok": True}


@app.delete("/memory/{fact_id}")
def forget_fact(fact_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    try:
        memory.delete_fact(account["id"], fact_id)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Memory could not be changed right now.") from exc
    return {"ok": True}


@app.delete("/memory")
def forget_all(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    try:
        memory.clear_facts(account["id"])
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Memory could not be cleared right now.") from exc
    return {"ok": True}


class ProfileRequest(BaseModel):
    name: str | None = Field(default=None, max_length=40)
    # A data:image URL from the gallery, a preset:N avatar, or "" to remove the picture.
    avatar: str | None = Field(default=None, max_length=260_000)
    # The background picture: a data:image URL, or "" to remove it.
    cover: str | None = Field(default=None, max_length=420_000)


class UsernameRequest(BaseModel):
    username: str = Field(min_length=3, max_length=60)


class FriendResponse(BaseModel):
    username: str = Field(min_length=3, max_length=60)
    accept: bool = True


class CallRequest(BaseModel):
    video: bool = False


class GroupCallJoinRequest(BaseModel):
    video: bool = False


class GroupSignalRequest(BaseModel):
    to: int
    kind: str = Field(max_length=10)
    payload: str = Field(default="", max_length=20_000)


class SignalRequest(BaseModel):
    kind: str = Field(max_length=10)
    payload: str = Field(default="", max_length=20_000)


class PrivacyRequest(BaseModel):
    last_seen_visible: bool | None = None
    disappear_seconds: int | None = None


class MessageRequest(BaseModel):
    # Text, or for kind "voice" a data:audio URL of a recorded note (checked in social.py).
    text: str = Field(min_length=1, max_length=400_000)
    kind: str = Field(default="text", max_length=10)
    reply_to: int | None = None


def _social(action):
    """Runs a social action; a SocialError becomes a readable 400 for the app to show."""
    try:
        return action()
    except social.SocialError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="That did not work right now. Try again.") from exc


@app.get("/me/profile")
def my_profile(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"profile": _social(lambda: social.profile(account["id"]))}


@app.put("/me/profile")
def update_my_profile(request: ProfileRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"profile": _social(lambda: social.update_profile(account["id"], request.name, request.avatar, request.cover))}


@app.get("/users/search")
def search_users(q: str = "", authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"users": _social(lambda: social.search(account["id"], q))}


@app.get("/friends")
def list_friends(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: social.friends(account["id"]))


@app.post("/friends/request")
def ask_friend(request: UsernameRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: social.request_friend(account["id"], request.username))


@app.post("/friends/respond")
def answer_friend(request: FriendResponse, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: social.respond_friend(account["id"], request.username, request.accept))
    return {"ok": True}


@app.post("/friends/remove")
def unfriend(request: UsernameRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: social.remove_friend(account["id"], request.username))
    return {"ok": True}


class NicknameRequest(BaseModel):
    username: str = Field(min_length=3, max_length=60)
    nickname: str = Field(default="", max_length=40)


class StatusRequest(BaseModel):
    kind: str = Field(max_length=10)
    content: str = Field(min_length=1, max_length=10_000_000)


@app.put("/friends/nickname")
def name_friend(request: NicknameRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: social.set_nickname(account["id"], request.username, request.nickname))
    return {"ok": True}


@app.get("/status")
def statuses(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: social.list_statuses(account["id"]))


@app.post("/status")
def post_status(request: StatusRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: social.create_status(account["id"], request.kind, request.content))
    return {"ok": True}


@app.post("/status/{status_id}/view")
def seen_status(status_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: social.view_status(account["id"], status_id))
    return {"ok": True}


@app.delete("/status/{status_id}")
def remove_status(status_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: social.delete_status(account["id"], status_id))
    return {"ok": True}


class MediaPart(BaseModel):
    token: str = Field(min_length=1, max_length=64)
    index: int = Field(ge=0, le=64)
    mime: str = Field(max_length=100)
    data: str = Field(max_length=3_000_000)


class MediaFinish(BaseModel):
    token: str = Field(min_length=1, max_length=64)
    count: int = Field(ge=1, le=64)


class CommentRequest(BaseModel):
    text: str = Field(max_length=400)


class ReactRequest(BaseModel):
    emoji: str = Field(max_length=16)


class EditRequest(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


class ReportRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    reason: str = Field(max_length=32)
    message_id: int | None = None
    scope: str | None = Field(default=None, max_length=8)


class TypingRequest(BaseModel):
    scope: str = Field(max_length=10)
    ref: str = Field(max_length=60)


class ZynkAsk(BaseModel):
    question: str = Field(max_length=1000)


class LocationRequest(BaseModel):
    lat: float
    lng: float
    label: str = Field(default="", max_length=120)


@app.post("/media/part")
def media_part(request: MediaPart, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: media.add_part(account["id"], request.token, request.index, request.mime, request.data))
    return {"ok": True}


@app.post("/media/finish")
def media_finish(request: MediaFinish, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"url": _social(lambda: media.finish(account["id"], request.token, request.count))}


@app.get("/media/{token}")
def media_get(token: str, request: Request):
    """Serves a photo or video. Video needs byte ranges so that phones can start and seek it."""
    found = media.fetch(token)
    if not found:
        raise HTTPException(status_code=404, detail="Not found.")
    data, mime = found
    headers = {"Accept-Ranges": "bytes", "Cache-Control": "public, max-age=31536000, immutable"}
    range_header = request.headers.get("range")
    if range_header and range_header.startswith("bytes="):
        start_text, _, end_text = range_header[6:].partition("-")
        size = len(data)
        start = int(start_text) if start_text else max(0, size - int(end_text or 0))
        end = int(end_text) if (end_text and start_text) else size - 1
        end = min(end, size - 1)
        if start > end or start >= size:
            return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
        return Response(content=data[start:end + 1], status_code=206, media_type=mime, headers=headers)
    return Response(content=data, media_type=mime, headers=headers)


@app.post("/status/{status_id}/like")
def like_status(status_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: engage.toggle_like(account["id"], status_id))


@app.get("/status/{status_id}/comments")
def status_comments(status_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: engage.list_comments(account["id"], status_id))


@app.post("/status/{status_id}/comments")
def comment_status(status_id: int, request: CommentRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"comment": _social(lambda: engage.add_comment(account["id"], status_id, request.text))}


@app.post("/blocks/{username}")
def block_person(username: str, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: social.set_block(account["id"], username, True))
    return {"ok": True}


@app.delete("/blocks/{username}")
def unblock_person(username: str, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: social.set_block(account["id"], username, False))
    return {"ok": True}


@app.post("/typing")
def typing_ping(request: TypingRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: social.set_typing(account["id"], request.scope, request.ref))
    return {"ok": True}


@app.get("/typing")
def typing_who(scope: str, ref: str, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"typing": _social(lambda: social.who_typing(account["id"], scope, ref))}


@app.post("/presence/ping")
def ping(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: presence.ping(account["id"]))
    return {"ok": True}


@app.put("/me/location")
def share_location(request: LocationRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: presence.set_location(account["id"], request.lat, request.lng, request.label))
    return {"ok": True}


@app.post("/calls/{username}")
def start_call(username: str, request: CallRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"call": _social(lambda: calls.start(account["id"], username, request.video))}


@app.get("/calls/ice")
def call_ice(authorization: str | None = Header(default=None)) -> dict:
    """How the two phones find each other. STUN always; a TURN relay too when the server has one configured,
    so a call still connects when the two phones are on different networks."""
    _require_account(authorization)
    servers: list[dict] = [{"urls": "stun:stun.l.google.com:19302"}, {"urls": "stun:stun1.l.google.com:19302"}]
    urls = [u.strip() for u in os.environ.get("TURN_URLS", "").split(",") if u.strip()]
    user = os.environ.get("TURN_USERNAME", "").strip()
    secret = os.environ.get("TURN_CREDENTIAL", "").strip()
    if urls and user and secret:
        servers.append({"urls": urls, "username": user, "credential": secret})
    else:
        # Stopgap until the server has its own TURN account: Metered's public test relay, so calls still
        # connect between different networks. Replace with TURN_URLS / TURN_USERNAME / TURN_CREDENTIAL.
        servers.append({
            "urls": ["turn:openrelay.metered.ca:80", "turn:openrelay.metered.ca:443", "turn:openrelay.metered.ca:443?transport=tcp"],
            "username": "openrelayproject",
            "credential": "openrelayproject",
        })
    return {"iceServers": servers}


@app.get("/calls/state")
def call_state(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: calls.state(account["id"]))


@app.post("/calls/{call_id}/accept")
def accept_call(call_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"call": _social(lambda: calls.accept(account["id"], call_id))}


@app.post("/calls/{call_id}/decline")
def decline_call(call_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: calls.decline(account["id"], call_id))


@app.post("/calls/{call_id}/end")
def end_call(call_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: calls.end(account["id"], call_id))


@app.post("/calls/{call_id}/signal")
def send_call_signal(call_id: int, request: SignalRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: calls.signal(account["id"], call_id, request.kind, request.payload))


@app.get("/calls/{call_id}/poll")
def poll_call(call_id: int, after: int = 0, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: calls.poll(account["id"], call_id, after))


@app.get("/groups/{group_id}/call")
def group_call_state(group_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: groupcalls.state(account["id"], group_id))


@app.post("/groups/{group_id}/call/join")
def group_call_join(group_id: int, request: GroupCallJoinRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: groupcalls.join(account["id"], group_id, request.video))


@app.post("/groups/{group_id}/call/leave")
def group_call_leave(group_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: groupcalls.leave(account["id"], group_id))


@app.post("/group-calls/{call_id}/signal")
def group_call_signal(call_id: int, request: GroupSignalRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: groupcalls.signal(account["id"], call_id, request.to, request.kind, request.payload))


@app.get("/group-calls/{call_id}/poll")
def group_call_poll(call_id: int, after: int = 0, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: groupcalls.poll(account["id"], call_id, after))


@app.get("/me/privacy")
def get_my_privacy(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: presence.get_privacy(account["id"]))


@app.put("/me/privacy")
def update_my_privacy(request: PrivacyRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: presence.set_privacy(account["id"], request.last_seen_visible, request.disappear_seconds))


@app.delete("/me/location")
def stop_location(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: presence.stop_sharing(account["id"]))
    return {"ok": True}


@app.get("/map")
def map_people(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: presence.map_people(account["id"]))


@app.get("/maps/config")
def maps_config() -> dict:
    """The Google Maps key for the browser. Set GOOGLE_MAPS_API_KEY in the environment."""
    return {"key": os.environ.get("GOOGLE_MAPS_API_KEY", "")}


@app.post("/dm/{username}/zynk-ai")
def ask_zynk_in_dm(username: str, request: ZynkAsk, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"message": _social(lambda: social.ask_zynk(account["id"], username, request.question))}


@app.post("/dm/messages/{message_id}/react")
def react_dm(message_id: int, request: ReactRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: engage.react(account["id"], "dm", message_id, request.emoji))


@app.post("/groups/messages/{message_id}/react")
def react_group(message_id: int, request: ReactRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: engage.react(account["id"], "group", message_id, request.emoji))


@app.put("/dm/messages/{message_id}")
def edit_dm(message_id: int, request: EditRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: social.edit_message(account["id"], message_id, request.text))


@app.delete("/dm/messages/{message_id}")
def delete_dm(message_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: social.delete_message(account["id"], message_id))


@app.put("/groups/messages/{message_id}")
def edit_group_msg(message_id: int, request: EditRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: groups.edit_group_message(account["id"], message_id, request.text))


@app.delete("/groups/messages/{message_id}")
def delete_group_msg(message_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: groups.delete_group_message(account["id"], message_id))


@app.post("/reports")
def report_person(request: ReportRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: social.report(account["id"], request.username, request.reason, request.message_id, request.scope))
    return {"ok": True}


@app.get("/dm/inbox")
def dm_inbox(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"friends": _social(lambda: social.inbox(account["id"]))}


@app.get("/dm/{username}")
def read_messages(username: str, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"messages": _social(lambda: social.messages_with(account["id"], username))}


@app.post("/dm/{username}")
def send_dm(username: str, request: MessageRequest, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"message": _social(lambda: social.send_message(account["id"], username, request.text, request.kind, request.reply_to))}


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


# ---------- Push notifications ----------

class PushSubscription(BaseModel):
    endpoint: str = Field(min_length=1, max_length=2000)
    keys: dict


class PushEndpoint(BaseModel):
    endpoint: str = Field(min_length=1, max_length=2000)


@app.get("/push/key")
def push_key() -> dict:
    return {"key": os.environ.get("VAPID_PUBLIC_KEY") or None}


@app.post("/push/subscribe")
def push_subscribe(request: PushSubscription, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    p256dh, auth = request.keys.get("p256dh"), request.keys.get("auth")
    if not p256dh or not auth:
        raise HTTPException(status_code=400, detail="That notification setting could not be saved.")
    try:
        push.save_subscription(account["id"], request.endpoint, p256dh, auth)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Notifications could not be turned on right now.") from exc
    return {"ok": True}


@app.post("/push/unsubscribe")
def push_unsubscribe(request: PushEndpoint, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    push.remove_subscription(account["id"], request.endpoint)
    return {"ok": True}


# ---------- Groups ----------

class GroupCreate(BaseModel):
    name: str = Field(max_length=60)
    members: list[str] = Field(default_factory=list, max_length=200)


class GroupName(BaseModel):
    name: str = Field(max_length=60)


class GroupPerson(BaseModel):
    username: str = Field(min_length=1, max_length=60)


class GroupRole(BaseModel):
    username: str = Field(min_length=1, max_length=60)
    role: str = Field(max_length=10)


class GroupText(BaseModel):
    # Text, or for kind "voice" a data:audio URL (checked in groups.py / social.py, which apply the real limits).
    text: str = Field(max_length=400_000)
    kind: str = Field(default="text", max_length=10)
    reply_to: int | None = None


@app.get("/groups")
def list_groups(authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"groups": _social(lambda: groups.list_groups(account["id"]))}


@app.post("/groups")
def create_group(request: GroupCreate, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: groups.create_group(account["id"], request.name, request.members))


@app.get("/groups/{group_id}")
def read_group(group_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return _social(lambda: groups.get_group(account["id"], group_id))


@app.put("/groups/{group_id}")
def rename_group(group_id: int, request: GroupName, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: groups.rename_group(account["id"], group_id, request.name))
    return {"ok": True}


@app.post("/groups/{group_id}/members")
def add_group_member(group_id: int, request: GroupPerson, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: groups.add_member(account["id"], group_id, request.username))
    return {"ok": True}


@app.post("/groups/{group_id}/members/remove")
def remove_group_member(group_id: int, request: GroupPerson, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: groups.remove_member(account["id"], group_id, request.username))
    return {"ok": True}


@app.post("/groups/{group_id}/role")
def set_group_role(group_id: int, request: GroupRole, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: groups.set_role(account["id"], group_id, request.username, request.role))
    return {"ok": True}


@app.post("/groups/{group_id}/leave")
def leave_group(group_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    _social(lambda: groups.leave_group(account["id"], group_id))
    return {"ok": True}


@app.get("/groups/{group_id}/messages")
def read_group_messages(group_id: int, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"messages": _social(lambda: groups.group_messages(account["id"], group_id))}


@app.post("/groups/{group_id}/messages")
def send_group_message(group_id: int, request: GroupText, authorization: str | None = Header(default=None)) -> dict:
    account = _require_account(authorization)
    return {"message": _social(lambda: groups.send_group_message(account["id"], group_id, request.text, request.kind, request.reply_to))}
