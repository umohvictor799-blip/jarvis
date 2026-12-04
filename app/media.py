"""Photos and videos for chats, groups and statuses.

Uploads come in parts of about 2 MB so that no single request nears the size limit of the host.
A finished file gets an unguessable token, and its address is /media/<token>. That address is
public on purpose: pictures and videos in <img> and <video> tags cannot send a sign-in header."""

import base64
import secrets

from app import db
from app.social import SocialError

MAX_MEDIA_BYTES = 25 * 1024 * 1024  # a short phone video; larger ones are asked to be shorter
MAX_PART_CHARS = 3_000_000  # one part, as base64 text
PART_BYTES = 2_100_000  # divisible by 3, so parts join into valid base64 without padding in the middle
MAX_PARTS = 16


def _allowed(mime: str) -> bool:
    return mime.startswith("image/") or mime.startswith("video/") or mime.startswith("audio/")


def add_part(account_id: int, token: str, index: int, mime: str, data: str) -> None:
    if not token or len(token) > 64 or not token.replace("-", "").replace("_", "").isalnum():
        raise SocialError("That upload is not valid.")
    if index < 0 or index >= MAX_PARTS:
        raise SocialError("That upload is too large.")
    if len(data) > MAX_PART_CHARS:
        raise SocialError("That part is too large.")
    if not _allowed(mime):
        raise SocialError("Only photos, videos and voice notes can be sent.")
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO media_parts (token, idx, account_id, mime, data) VALUES (%s, %s, %s, %s, %s) "
            "ON CONFLICT (token, idx) DO UPDATE SET data = EXCLUDED.data, mime = EXCLUDED.mime",
            (token, index, account_id, mime, data),
        )


def finish(account_id: int, token: str, count: int) -> str:
    if count < 1 or count > MAX_PARTS:
        raise SocialError("That upload is not valid.")
    with db.connect() as conn:
        mine = conn.execute(
            "SELECT count(*), COALESCE(sum(length(data)), 0), min(mime) FROM media_parts "
            "WHERE token = %s AND account_id = %s AND idx < %s",
            (token, account_id, count),
        ).fetchone()
        if mine[0] != count:
            raise SocialError("Part of the upload did not arrive. Try again.")
        if mine[1] * 3 // 4 > MAX_MEDIA_BYTES:
            raise SocialError("That file is too big. Pick a shorter video or a smaller photo.")
        conn.execute(
            "INSERT INTO media (token, account_id, mime, data) "
            "SELECT %s, %s, %s, string_agg(data, '' ORDER BY idx) FROM media_parts WHERE token = %s",
            (token, account_id, mine[2], token),
        )
        conn.execute("DELETE FROM media_parts WHERE token = %s", (token,))
    return f"/media/{token}"


def new_token() -> str:
    return secrets.token_urlsafe(18)


def fetch(token: str) -> tuple[bytes, str] | None:
    with db.connect() as conn:
        row = conn.execute("SELECT mime, data FROM media WHERE token = %s", (token,)).fetchone()
    if not row:
        return None
    return base64.b64decode(row[1]), row[0]
