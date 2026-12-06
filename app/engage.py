"""Likes and comments on statuses, and emoji reactions on chat messages."""

from app import db, groups, push
from app.social import SocialError, _are_friends, _blocked_either, check_content, reactions_for

REACTIONS = ("👍", "❤️", "😂", "😮", "😢", "🙏")
MAX_COMMENT = 300


def _status_owner(conn, account_id: int, status_id: int) -> int:
    """Checks you may see this status (yours, or a friend's from the last 24 hours) and returns its owner."""
    row = conn.execute(
        "SELECT account_id FROM statuses WHERE id = %s AND created_at > now() - interval '24 hours'",
        (status_id,),
    ).fetchone()
    if not row:
        raise SocialError("That status has gone.")
    owner = row[0]
    if owner != account_id and not _are_friends(conn, account_id, owner):
        raise SocialError("You can only react to your friends' statuses.")
    return owner


def _name(conn, account_id: int) -> str:
    return conn.execute(
        "SELECT COALESCE(NULLIF(name, ''), username) FROM accounts WHERE id = %s", (account_id,)
    ).fetchone()[0]


def toggle_like(account_id: int, status_id: int) -> dict:
    with db.connect() as conn:
        owner = _status_owner(conn, account_id, status_id)
        removed = conn.execute(
            "DELETE FROM status_likes WHERE status_id = %s AND account_id = %s", (status_id, account_id)
        ).rowcount
        name = None
        if not removed:
            inserted = conn.execute(
                "INSERT INTO status_likes (status_id, account_id) VALUES (%s, %s) ON CONFLICT DO NOTHING RETURNING 1",
                (status_id, account_id),
            ).rowcount
            if inserted and owner != account_id:
                name = _name(conn, account_id)
        count = conn.execute("SELECT count(*) FROM status_likes WHERE status_id = %s", (status_id,)).fetchone()[0]
    # The owner gets a notification when someone likes their status (not when they unlike it).
    if name:
        push.notify(owner, name, "liked your status", url="/", tag=f"status-like-{status_id}")
    return {"liked": not removed, "likes": int(count)}


def list_comments(account_id: int, status_id: int) -> dict:
    with db.connect() as conn:
        _status_owner(conn, account_id, status_id)
        rows = conn.execute(
            "SELECT c.id, c.account_id, COALESCE(NULLIF(a.name, ''), a.username), c.content, c.created_at "
            "FROM status_comments c JOIN accounts a ON a.id = c.account_id "
            "WHERE c.status_id = %s ORDER BY c.id LIMIT 300",
            (status_id,),
        ).fetchall()
    return {"comments": [
        {"id": r[0], "mine": r[1] == account_id, "name": r[2], "text": r[3], "at": r[4].isoformat()}
        for r in rows
    ]}


def add_comment(account_id: int, status_id: int, text: str) -> dict:
    clean = text.strip()
    if not clean:
        raise SocialError("Write a comment first.")
    if len(clean) > MAX_COMMENT:
        raise SocialError("That comment is too long.")
    with db.connect() as conn:
        owner = _status_owner(conn, account_id, status_id)
        row = conn.execute(
            "INSERT INTO status_comments (status_id, account_id, content) VALUES (%s, %s, %s) "
            "RETURNING id, created_at",
            (status_id, account_id, clean),
        ).fetchone()
        name = _name(conn, account_id)
        # The comment also lands in the chat with the owner, shown with the photo or video it was made on.
        if owner != account_id and not _blocked_either(conn, account_id, owner):
            conn.execute(
                "INSERT INTO direct_messages (sender_id, recipient_id, content, kind, status_id) "
                "VALUES (%s, %s, %s, 'status', %s)",
                (account_id, owner, clean, status_id),
            )
    if owner != account_id:
        push.notify(owner, name, f"Commented on your status: {clean}", url="/", tag=f"status-{status_id}")
    return {"id": row[0], "mine": True, "name": name, "text": clean, "at": row[1].isoformat()}


def react(account_id: int, scope: str, message_id: int, emoji: str) -> dict:
    """Adds your reaction to a message, or removes it if you already gave that one."""
    if emoji not in REACTIONS:
        raise SocialError("That reaction is not available.")
    with db.connect() as conn:
        if scope == "dm":
            row = conn.execute(
                "SELECT sender_id, recipient_id FROM direct_messages WHERE id = %s", (message_id,)
            ).fetchone()
            if not row or account_id not in row:
                raise SocialError("That message has gone.")
            other = row[1] if row[0] == account_id else row[0]
            if not _are_friends(conn, account_id, other):
                raise SocialError("You can react once you are friends.")
        elif scope == "group":
            row = conn.execute("SELECT group_id FROM group_messages WHERE id = %s", (message_id,)).fetchone()
            if not row:
                raise SocialError("That message has gone.")
            groups._require_member(conn, row[0], account_id)
        else:
            raise SocialError("Unknown message.")
        removed = conn.execute(
            "DELETE FROM message_reactions WHERE scope = %s AND message_id = %s AND account_id = %s AND emoji = %s",
            (scope, message_id, account_id, emoji),
        ).rowcount
        if not removed:
            conn.execute(
                "INSERT INTO message_reactions (scope, message_id, account_id, emoji) VALUES (%s, %s, %s, %s) "
                "ON CONFLICT DO NOTHING",
                (scope, message_id, account_id, emoji),
            )
        summary = reactions_for(conn, scope, [message_id], account_id).get(message_id, [])
    return {"reactions": summary}
