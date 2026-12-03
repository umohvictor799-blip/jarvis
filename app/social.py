"""Other people: profile pictures, finding users by username, friends, and direct messages.

Everything here needs a signed-in account. Friends can message each other; strangers cannot.
"""

from app import db, push

MAX_AVATAR_CHARS = 250_000  # a 256px JPEG is far smaller; this only stops abuse
MAX_DM_CHARS = 2000
AVATAR_PREFIXES = ("data:image/jpeg;base64,", "data:image/png;base64,", "data:image/webp;base64,")
PRESET_AVATARS = {f"preset:{n}" for n in range(1, 13)}


class SocialError(ValueError):
    """A problem the user can fix, such as an unknown username or a message that is too long."""


def _card(row) -> dict:
    """A public view of an account: never the password or the session data."""
    return {"id": row[0], "username": row[1], "name": row[2], "avatar": row[3]}


def profile(account_id: int) -> dict:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT id, username, name, avatar FROM accounts WHERE id = %s", (account_id,)
        ).fetchone()
    if not row:
        raise SocialError("That account no longer exists.")
    return _card(row)


def update_profile(account_id: int, name: str | None, avatar: str | None) -> dict:
    with db.connect() as conn:
        if name is not None:
            clean = name.strip()[:40]
            if not clean:
                raise SocialError("Your name cannot be empty.")
            conn.execute("UPDATE accounts SET name = %s WHERE id = %s", (clean, account_id))
        if avatar is not None:
            if avatar == "":
                conn.execute("UPDATE accounts SET avatar = NULL WHERE id = %s", (account_id,))
            elif avatar in PRESET_AVATARS:
                conn.execute("UPDATE accounts SET avatar = %s WHERE id = %s", (avatar, account_id))
            elif avatar.startswith(AVATAR_PREFIXES) and len(avatar) <= MAX_AVATAR_CHARS:
                conn.execute("UPDATE accounts SET avatar = %s WHERE id = %s", (avatar, account_id))
            else:
                raise SocialError("Pick a picture under 250 KB, or one of the avatars.")
    return profile(account_id)


def search(account_id: int, query: str) -> list[dict]:
    q = query.strip().lower()
    if len(q) < 2:
        raise SocialError("Type at least 2 letters to search.")
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT id, username, name, avatar FROM accounts "
            "WHERE id <> %s AND (username ILIKE %s OR name ILIKE %s) "
            "ORDER BY username LIMIT 20",
            (account_id, f"%{q}%", f"%{q}%"),
        ).fetchall()
    return [_card(row) for row in rows]


def _account_id_for(conn, username: str) -> int:
    row = conn.execute("SELECT id FROM accounts WHERE username = %s", (username.strip().lower(),)).fetchone()
    if not row:
        raise SocialError("No Jarvisbot account has that username.")
    return row[0]


def _added_event(conn, adder: int, added: int) -> None:
    """The line both people see in their chat: "X added Y". Shown as a system line, not a message."""
    conn.execute(
        "INSERT INTO direct_messages (sender_id, recipient_id, content, kind) VALUES (%s, %s, 'added', 'added')",
        (adder, added),
    )


def request_friend(account_id: int, username: str) -> dict:
    with db.connect() as conn:
        other = _account_id_for(conn, username)
        if other == account_id:
            raise SocialError("That is your own username.")
        # If they already asked you, asking back means you are now friends.
        reverse = conn.execute(
            "SELECT id, status FROM friendships WHERE requester_id = %s AND addressee_id = %s",
            (other, account_id),
        ).fetchone()
        if reverse:
            if reverse[1] != "accepted":
                conn.execute("UPDATE friendships SET status = 'accepted' WHERE id = %s", (reverse[0],))
                _added_event(conn, other, account_id)
            return {"status": "accepted"}
        conn.execute(
            "INSERT INTO friendships (requester_id, addressee_id, status) VALUES (%s, %s, 'pending') "
            "ON CONFLICT (requester_id, addressee_id) DO NOTHING",
            (account_id, other),
        )
    return {"status": "pending"}


def respond_friend(account_id: int, username: str, accept: bool) -> None:
    with db.connect() as conn:
        other = _account_id_for(conn, username)
        if accept:
            done = conn.execute(
                "UPDATE friendships SET status = 'accepted' "
                "WHERE requester_id = %s AND addressee_id = %s AND status = 'pending'",
                (other, account_id),
            )
            if done.rowcount:
                _added_event(conn, other, account_id)
        else:
            conn.execute(
                "DELETE FROM friendships WHERE requester_id = %s AND addressee_id = %s AND status = 'pending'",
                (other, account_id),
            )


def remove_friend(account_id: int, username: str) -> None:
    with db.connect() as conn:
        other = _account_id_for(conn, username)
        conn.execute(
            "DELETE FROM friendships WHERE (requester_id = %s AND addressee_id = %s) "
            "OR (requester_id = %s AND addressee_id = %s)",
            (account_id, other, other, account_id),
        )


def friends(account_id: int) -> dict:
    """Accepted friends, plus requests waiting for you and requests you sent."""
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT a.id, a.username, a.name, a.avatar, f.status, f.requester_id = %s "
            "FROM friendships f JOIN accounts a "
            "ON a.id = CASE WHEN f.requester_id = %s THEN f.addressee_id ELSE f.requester_id END "
            "WHERE f.requester_id = %s OR f.addressee_id = %s ORDER BY a.username",
            (account_id, account_id, account_id, account_id),
        ).fetchall()
    result = {"friends": [], "incoming": [], "outgoing": []}
    for row in rows:
        card = _card(row[:4])
        if row[4] == "accepted":
            result["friends"].append(card)
        elif row[5]:
            result["outgoing"].append(card)
        else:
            result["incoming"].append(card)
    return result


def _are_friends(conn, account_id: int, other: int) -> bool:
    return bool(
        conn.execute(
            "SELECT 1 FROM friendships WHERE status = 'accepted' AND "
            "((requester_id = %s AND addressee_id = %s) OR (requester_id = %s AND addressee_id = %s))",
            (account_id, other, other, account_id),
        ).fetchone()
    )


def messages_with(account_id: int, username: str, limit: int = 100) -> list[dict]:
    with db.connect() as conn:
        other = _account_id_for(conn, username)
        if not _are_friends(conn, account_id, other):
            raise SocialError("You can message people once you are friends.")
        # Opening the chat means you have read what they sent.
        conn.execute(
            "UPDATE direct_messages SET read_at = now() "
            "WHERE sender_id = %s AND recipient_id = %s AND read_at IS NULL",
            (other, account_id),
        )
        rows = conn.execute(
            "SELECT id, sender_id, content, created_at, kind, read_at FROM direct_messages "
            "WHERE (sender_id = %s AND recipient_id = %s) OR (sender_id = %s AND recipient_id = %s) "
            "ORDER BY id DESC LIMIT %s",
            (account_id, other, other, account_id, limit),
        ).fetchall()
    return [_message(row, account_id) for row in reversed(rows)]


def _message(row, account_id: int) -> dict:
    return {
        "id": row[0],
        "mine": row[1] == account_id,
        "text": row[2],
        "at": row[3].isoformat(),
        "kind": row[4],
        "read": row[5] is not None,
    }


def inbox(account_id: int) -> list[dict]:
    """Every friend with the latest line from your conversation with them, newest first."""
    data = friends(account_id)["friends"]
    if not data:
        return []
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT id, sender_id, content, created_at, kind, recipient_id, read_at FROM direct_messages "
            "WHERE sender_id = %s OR recipient_id = %s ORDER BY id DESC LIMIT 2000",
            (account_id, account_id),
        ).fetchall()
    last: dict[int, dict] = {}
    for row in rows:
        partner = row[5] if row[1] == account_id else row[1]
        if partner not in last:
            last[partner] = _message((row[0], row[1], row[2], row[3], row[4], row[6]), account_id)
    with db.connect() as conn:
        unread = dict(conn.execute(
            "SELECT sender_id, count(*) FROM direct_messages "
            "WHERE recipient_id = %s AND read_at IS NULL GROUP BY sender_id",
            (account_id,),
        ).fetchall())
        names = dict(conn.execute(
            "SELECT friend_id, nickname FROM contact_names WHERE owner_id = %s", (account_id,)
        ).fetchall())
    out = []
    for friend in data:
        item = dict(friend)
        item["last"] = last.get(friend["id"])
        item["unread"] = int(unread.get(friend["id"], 0))
        item["nickname"] = names.get(friend["id"], "")
        out.append(item)
    out.sort(key=lambda item: item["last"]["id"] if item["last"] else 0, reverse=True)
    return out


MAX_VOICE_CHARS = 400_000  # about a minute of compressed audio


def send_message(account_id: int, username: str, text: str, kind: str = "text") -> dict:
    if kind == "voice":
        clean = text.strip()
        if not clean.startswith("data:audio/"):
            raise SocialError("That voice note could not be read. Record it again.")
        if len(clean) > MAX_VOICE_CHARS:
            raise SocialError("That voice note is too long. Keep it under a minute.")
    elif kind == "text":
        clean = text.strip()
        if not clean:
            raise SocialError("Write a message first.")
        if len(clean) > MAX_DM_CHARS:
            raise SocialError("That message is too long.")
    else:
        raise SocialError("Unknown message type.")
    with db.connect() as conn:
        other = _account_id_for(conn, username)
        if not _are_friends(conn, account_id, other):
            raise SocialError("You can message people once you are friends.")
        row = conn.execute(
            "INSERT INTO direct_messages (sender_id, recipient_id, content, kind) VALUES (%s, %s, %s, %s) "
            "RETURNING id, created_at",
            (account_id, other, clean, kind),
        ).fetchone()
    with db.connect() as conn:
        sender = conn.execute(
            "SELECT COALESCE(NULLIF(name, ''), username) FROM accounts WHERE id = %s", (account_id,)
        ).fetchone()[0]
    push.notify(other, sender, "Voice note" if kind == "voice" else clean, url="/", tag=f"dm-{account_id}")
    return {"id": row[0], "mine": True, "text": clean, "at": row[1].isoformat(), "kind": kind}


def set_nickname(account_id: int, username: str, nickname: str) -> None:
    clean = nickname.strip()[:40]
    with db.connect() as conn:
        other = _account_id_for(conn, username)
        if not _are_friends(conn, account_id, other):
            raise SocialError("You can name contacts once you are friends.")
        if clean:
            conn.execute(
                "INSERT INTO contact_names (owner_id, friend_id, nickname) VALUES (%s, %s, %s) "
                "ON CONFLICT (owner_id, friend_id) DO UPDATE SET nickname = EXCLUDED.nickname",
                (account_id, other, clean),
            )
        else:
            conn.execute(
                "DELETE FROM contact_names WHERE owner_id = %s AND friend_id = %s", (account_id, other)
            )


# ---------- Status: text or photo updates that friends can see for 24 hours ----------

MAX_STATUS_TEXT = 500
MAX_STATUS_PHOTO_CHARS = 1_500_000  # a 1080px JPEG, about 1 MB
MAX_STATUS_VIDEO_CHARS = 8_400_000  # about a 6 MB video


def create_status(account_id: int, kind: str, content: str) -> None:
    if kind == "text":
        clean = content.strip()
        if not clean:
            raise SocialError("Write something for your status.")
        if len(clean) > MAX_STATUS_TEXT:
            raise SocialError("That status is too long.")
    elif kind == "image":
        if not content.startswith("data:image/") or len(content) > MAX_STATUS_PHOTO_CHARS:
            raise SocialError("Pick a photo under 1 MB.")
        clean = content
    elif kind == "video":
        if not content.startswith("data:video/") or len(content) > MAX_STATUS_VIDEO_CHARS:
            raise SocialError("Pick a video under 6 MB.")
        clean = content
    else:
        raise SocialError("Unknown status type.")
    with db.connect() as conn:
        # Statuses vanish after 24 hours: remove the expired ones as new ones arrive.
        conn.execute("DELETE FROM statuses WHERE created_at < now() - interval '24 hours'")
        conn.execute(
            "INSERT INTO statuses (account_id, kind, content) VALUES (%s, %s, %s)", (account_id, kind, clean)
        )


def list_statuses(account_id: int) -> dict:
    """Your statuses (with who viewed them) and your friends' statuses from the last 24 hours."""
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT s.id, s.account_id, a.username, a.name, a.avatar, s.kind, s.content, s.created_at, "
            "(sv.viewer_id IS NOT NULL) "
            "FROM statuses s JOIN accounts a ON a.id = s.account_id "
            "LEFT JOIN status_views sv ON sv.status_id = s.id AND sv.viewer_id = %s "
            "WHERE s.created_at > now() - interval '24 hours' AND (s.account_id = %s OR s.account_id IN ("
            "  SELECT CASE WHEN requester_id = %s THEN addressee_id ELSE requester_id END FROM friendships "
            "  WHERE status = 'accepted' AND (requester_id = %s OR addressee_id = %s))) "
            "ORDER BY s.created_at",
            (account_id, account_id, account_id, account_id, account_id),
        ).fetchall()
        view_counts = dict(conn.execute(
            "SELECT sv.status_id, count(*) FROM status_views sv JOIN statuses s ON s.id = sv.status_id "
            "WHERE s.account_id = %s GROUP BY sv.status_id",
            (account_id,),
        ).fetchall())
    mine, by_user = [], {}
    for row in rows:
        item = {
            "id": row[0], "kind": row[5], "content": row[6], "at": row[7].isoformat(), "viewed": bool(row[8]),
        }
        if row[1] == account_id:
            item["views"] = int(view_counts.get(row[0], 0))
            mine.append(item)
        else:
            user = by_user.setdefault(row[1], {
                "user": {"id": row[1], "username": row[2], "name": row[3], "avatar": row[4]},
                "items": [],
            })
            user["items"].append(item)
    friends_status = list(by_user.values())
    for entry in friends_status:
        entry["all_viewed"] = all(item["viewed"] for item in entry["items"])
    return {"mine": mine, "friends": friends_status}


def view_status(account_id: int, status_id: int) -> None:
    with db.connect() as conn:
        owner = conn.execute("SELECT account_id FROM statuses WHERE id = %s", (status_id,)).fetchone()
        if not owner:
            raise SocialError("That status has gone.")
        if owner[0] != account_id and not conn.execute(
            "SELECT 1 FROM friendships WHERE status = 'accepted' AND "
            "((requester_id = %s AND addressee_id = %s) OR (requester_id = %s AND addressee_id = %s))",
            (account_id, owner[0], owner[0], account_id),
        ).fetchone():
            raise SocialError("You can only see your friends' statuses.")
        conn.execute(
            "INSERT INTO status_views (status_id, viewer_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
            (status_id, account_id),
        )


def delete_status(account_id: int, status_id: int) -> None:
    with db.connect() as conn:
        conn.execute("DELETE FROM statuses WHERE id = %s AND account_id = %s", (status_id, account_id))
