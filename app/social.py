"""Other people: profile pictures, finding users by username, friends, and direct messages.

Everything here needs a signed-in account. Friends can message each other; strangers cannot.
"""

from app import db, llm, presence, push

MAX_AVATAR_CHARS = 250_000  # a 256px JPEG is far smaller; this only stops abuse
MAX_COVER_CHARS = 400_000  # the background picture, a resized JPEG; this only stops abuse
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
            "SELECT id, username, name, avatar, cover FROM accounts WHERE id = %s", (account_id,)
        ).fetchone()
    if not row:
        raise SocialError("That account no longer exists.")
    card = _card(row)
    card["cover"] = row[4]
    return card


def update_profile(account_id: int, name: str | None, avatar: str | None, cover: str | None = None) -> dict:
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
        if cover is not None:
            if cover == "":
                conn.execute("UPDATE accounts SET cover = NULL WHERE id = %s", (account_id,))
            elif cover.startswith(AVATAR_PREFIXES) and len(cover) <= MAX_COVER_CHARS:
                conn.execute("UPDATE accounts SET cover = %s WHERE id = %s", (cover, account_id))
            else:
                raise SocialError("Pick a picture under 400 KB for the background.")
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
        raise SocialError("No Zynk account has that username.")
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
        done = conn.execute(
            "INSERT INTO friendships (requester_id, addressee_id, status) VALUES (%s, %s, 'pending') "
            "ON CONFLICT (requester_id, addressee_id) DO NOTHING",
            (account_id, other),
        )
        sender = None
        if done.rowcount:
            sender = conn.execute(
                "SELECT COALESCE(NULLIF(name, ''), username) FROM accounts WHERE id = %s", (account_id,)
            ).fetchone()[0]
    if sender:
        push.notify(other, sender, "Sent you a friend request", url="/", tag=f"friend-{account_id}")
    return {"status": "pending"}


def respond_friend(account_id: int, username: str, accept: bool) -> None:
    accepter = None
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
                accepter = conn.execute(
                    "SELECT COALESCE(NULLIF(name, ''), username) FROM accounts WHERE id = %s", (account_id,)
                ).fetchone()[0]
        else:
            conn.execute(
                "DELETE FROM friendships WHERE requester_id = %s AND addressee_id = %s AND status = 'pending'",
                (other, account_id),
            )
    if accepter:
        push.notify(other, accepter, "Accepted your friend request", url="/", tag=f"friend-{account_id}")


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
    if result["friends"]:
        with db.connect() as conn:
            presence.attach(conn, result["friends"])
            mine = {row[0] for row in conn.execute(
                "SELECT blocked_id FROM user_blocks WHERE blocker_id = %s", (account_id,)
            ).fetchall()}
        for card in result["friends"]:
            card["blocked"] = card["id"] in mine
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
            "SELECT m.id, m.sender_id, m.content, m.created_at, m.kind, m.read_at, m.reply_name, m.reply_text, m.edited_at, "
            "st.kind, st.content FROM direct_messages m LEFT JOIN statuses st ON st.id = m.status_id "
            "WHERE ((m.sender_id = %s AND m.recipient_id = %s) OR (m.sender_id = %s AND m.recipient_id = %s)) "
            "AND (m.expires_at IS NULL OR m.expires_at > now()) "
            "ORDER BY m.id DESC LIMIT %s",
            (account_id, other, other, account_id, limit),
        ).fetchall()
    messages = [_message(row, account_id) for row in reversed(rows)]
    with db.connect() as conn:
        reacts = reactions_for(conn, "dm", [m["id"] for m in messages], account_id)
    for message in messages:
        message["reactions"] = reacts.get(message["id"], [])
    return messages


def _message(row, account_id: int) -> dict:
    # Row layout: id, sender, content, created_at, kind, read_at, reply_name, reply_text, edited_at, [status kind, status content]
    reply = {"name": row[6], "text": row[7]} if len(row) > 7 and row[6] else None
    kind = row[4]
    message = {
        "id": row[0],
        "mine": row[1] == account_id,
        "text": "" if kind == "deleted" else row[2],
        "at": row[3].isoformat(),
        "kind": kind,
        "read": row[5] is not None,
        "reactions": [],
        "reply": reply,
        "edited": len(row) > 8 and row[8] is not None,
    }
    if kind == "status" and len(row) > 10:
        # The status the comment was made on: its photo or video (or text) comes with the message.
        # kind is None when the status has already passed its 24 hours.
        message["status"] = {"kind": row[9], "content": row[10], "gone": row[9] is None}
    return message


def quote_text(kind: str, content: str) -> str:
    """What a reply shows of the message it answers."""
    return {"voice": "Voice note", "image": "Photo", "video": "Video"}.get(kind, content)[:140]


def _blocked_either(conn, a: int, b: int) -> bool:
    """True when either person has blocked the other."""
    return conn.execute(
        "SELECT 1 FROM user_blocks WHERE (blocker_id = %s AND blocked_id = %s) OR (blocker_id = %s AND blocked_id = %s)",
        (a, b, b, a),
    ).fetchone() is not None


def reactions_for(conn, scope: str, ids: list[int], account_id: int) -> dict[int, list[dict]]:
    """Emoji reactions per message: how many gave each emoji, and whether you did."""
    if not ids:
        return {}
    rows = conn.execute(
        "SELECT message_id, emoji, count(*), bool_or(account_id = %s) FROM message_reactions "
        "WHERE scope = %s AND message_id = ANY(%s) GROUP BY message_id, emoji",
        (account_id, scope, ids),
    ).fetchall()
    out: dict[int, list[dict]] = {}
    for message_id, emoji, count, mine in rows:
        out.setdefault(message_id, []).append({"emoji": emoji, "count": int(count), "mine": bool(mine)})
    return out


def check_content(conn, account_id: int, kind: str, text: str, max_text: int = MAX_DM_CHARS) -> str:
    """Checks what a chat message carries and returns the clean value to store.
    text: plain words. voice: a data:audio URL. image or video: /media/<token> of a file you uploaded."""
    clean = text.strip()
    if kind == "text":
        if not clean:
            raise SocialError("Write a message first.")
        if len(clean) > max_text:
            raise SocialError("That message is too long.")
        return clean
    if kind == "voice":
        if not clean.startswith("data:audio/"):
            raise SocialError("That voice note could not be read. Record it again.")
        if len(clean) > MAX_VOICE_CHARS:
            raise SocialError("That voice note is too long. Keep it under a minute.")
        return clean
    if kind in ("image", "video"):
        token = clean[len("/media/"):] if clean.startswith("/media/") else ""
        row = conn.execute(
            "SELECT mime FROM media WHERE token = %s AND account_id = %s", (token, account_id)
        ).fetchone() if token else None
        if not row or not row[0].startswith(kind + "/"):
            raise SocialError("That file did not upload. Try sending it again.")
        return clean
    raise SocialError("Unknown message type.")


def _pair_key(a: int, b: int) -> str:
    low, high = sorted((a, b))
    return f"dm:{low}:{high}"


def who_typing_in(account_id: int, keys: list[str]) -> set[str]:
    """Chat keys where someone else is typing right now (the last few seconds)."""
    if not keys:
        return set()
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT DISTINCT chat_key FROM typing WHERE chat_key = ANY(%s) AND account_id <> %s "
            "AND updated_at > now() - interval '4 seconds'",
            (keys, account_id),
        ).fetchall()
    return {row[0] for row in rows}


def inbox(account_id: int) -> list[dict]:
    """Every friend with the latest line from your conversation with them, newest first."""
    data = friends(account_id)["friends"]
    if not data:
        return []
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT id, sender_id, content, created_at, kind, recipient_id, read_at FROM direct_messages "
            "WHERE (sender_id = %s OR recipient_id = %s) AND (expires_at IS NULL OR expires_at > now()) ORDER BY id DESC LIMIT 2000",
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
    keys = {friend["id"]: _pair_key(account_id, friend["id"]) for friend in data}
    typing_now = who_typing_in(account_id, list(keys.values()))
    out = []
    for friend in data:
        item = dict(friend)
        item["last"] = last.get(friend["id"])
        item["typing"] = keys[friend["id"]] in typing_now
        item["unread"] = int(unread.get(friend["id"], 0))
        item["nickname"] = names.get(friend["id"], "")
        out.append(item)
    out.sort(key=lambda item: item["last"]["id"] if item["last"] else 0, reverse=True)
    return out


MAX_VOICE_CHARS = 400_000  # about a minute of compressed audio


def send_message(account_id: int, username: str, text: str, kind: str = "text", reply_to: int | None = None) -> dict:
    with db.connect() as conn:
        other = _account_id_for(conn, username)
        if not _are_friends(conn, account_id, other):
            raise SocialError("You can message people once you are friends.")
        if _blocked_either(conn, account_id, other):
            raise SocialError("You cannot message this person.")
        clean = check_content(conn, account_id, kind, text)
        reply_name, reply_text = _dm_quote(conn, account_id, other, reply_to)
        secs = conn.execute("SELECT disappear_seconds FROM accounts WHERE id = %s", (account_id,)).fetchone()[0] or 0
        row = conn.execute(
            "INSERT INTO direct_messages (sender_id, recipient_id, content, kind, reply_name, reply_text, expires_at) "
            "VALUES (%s, %s, %s, %s, %s, %s, CASE WHEN %s > 0 THEN now() + make_interval(secs => %s) END) RETURNING id, created_at",
            (account_id, other, clean, kind, reply_name, reply_text, secs, secs),
        ).fetchone()
        sender = conn.execute(
            "SELECT COALESCE(NULLIF(name, ''), username) FROM accounts WHERE id = %s", (account_id,)
        ).fetchone()[0]
    label = {"voice": "Voice note", "image": "Photo", "video": "Video"}.get(kind, clean)
    push.notify(other, sender, label, url="/", tag=f"dm-{account_id}")
    reply = {"name": reply_name, "text": reply_text} if reply_name else None
    return {"id": row[0], "mine": True, "text": clean, "at": row[1].isoformat(), "kind": kind,
            "read": False, "reactions": [], "reply": reply}


def _dm_quote(conn, account_id: int, other: int, reply_to: int | None) -> tuple:
    """The name and text of a message in this chat, to quote in a reply. Nothing if it is not there."""
    if not reply_to:
        return None, None
    row = conn.execute(
        "SELECT COALESCE(NULLIF(a.name, ''), a.username), m.content, m.kind FROM direct_messages m "
        "JOIN accounts a ON a.id = m.sender_id "
        "WHERE m.id = %s AND ((m.sender_id = %s AND m.recipient_id = %s) OR (m.sender_id = %s AND m.recipient_id = %s))",
        (reply_to, account_id, other, other, account_id),
    ).fetchone()
    return (row[0], quote_text(row[2], row[1])) if row else (None, None)


REPORT_REASONS = ("spam", "harassment", "scam", "inappropriate", "other")


def edit_message(account_id: int, message_id: int, text: str) -> dict:
    """Changes the text of a message you sent. Only text messages can be edited."""
    with db.connect() as conn:
        row = conn.execute("SELECT sender_id, kind FROM direct_messages WHERE id = %s", (message_id,)).fetchone()
        if not row or row[0] != account_id:
            raise SocialError("You can only edit your own messages.")
        if row[1] != "text":
            raise SocialError("Only text messages can be edited.")
        clean = check_content(conn, account_id, "text", text)
        conn.execute("UPDATE direct_messages SET content = %s, edited_at = now() WHERE id = %s", (clean, message_id))
    return {"id": message_id, "text": clean, "edited": True}


def delete_message(account_id: int, message_id: int) -> dict:
    """Deletes a message you sent for both people. It stays in the chat as 'This message was deleted'."""
    with db.connect() as conn:
        row = conn.execute("SELECT sender_id FROM direct_messages WHERE id = %s", (message_id,)).fetchone()
        if not row or row[0] != account_id:
            raise SocialError("You can only delete your own messages.")
        conn.execute(
            "UPDATE direct_messages SET kind = 'deleted', content = '', deleted_at = now(), "
            "reply_name = NULL, reply_text = NULL WHERE id = %s",
            (message_id,),
        )
    return {"id": message_id, "deleted": True}


def report(account_id: int, username: str, reason: str, message_id: int | None = None, scope: str | None = None) -> None:
    """Flags a person, or one message, for review. Nothing is shown to the other person."""
    if reason not in REPORT_REASONS:
        raise SocialError("Choose a reason for the report.")
    with db.connect() as conn:
        other = _account_id_for(conn, username)
        if other == account_id:
            raise SocialError("You cannot report yourself.")
        conn.execute(
            "INSERT INTO reports (reporter_id, reported_id, message_id, scope, reason) VALUES (%s, %s, %s, %s, %s)",
            (account_id, other, message_id, scope if scope in ("dm", "group") else None, reason),
        )


def set_block(account_id: int, username: str, blocked: bool) -> None:
    """Block or unblock someone. Blocking also stops their messages reaching you."""
    with db.connect() as conn:
        other = _account_id_for(conn, username)
        if other == account_id:
            raise SocialError("You cannot block yourself.")
        if blocked:
            conn.execute(
                "INSERT INTO user_blocks (blocker_id, blocked_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                (account_id, other),
            )
        else:
            conn.execute("DELETE FROM user_blocks WHERE blocker_id = %s AND blocked_id = %s", (account_id, other))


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
MAX_STATUS_PHOTO_CHARS = 1_500_000  # a 1080px JPEG, about 1 MB, sent inline


def create_status(account_id: int, kind: str, content: str) -> None:
    with db.connect() as conn:
        if kind == "text":
            clean = content.strip()
            if not clean:
                raise SocialError("Write something for your status.")
            if len(clean) > MAX_STATUS_TEXT:
                raise SocialError("That status is too long.")
        elif kind == "image" and content.startswith("data:image/"):
            if len(content) > MAX_STATUS_PHOTO_CHARS:
                raise SocialError("Pick a photo under 1 MB.")
            clean = content
        elif kind in ("image", "video"):
            clean = check_content(conn, account_id, kind, content)
        else:
            raise SocialError("Unknown status type.")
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
        ids = [row[0] for row in rows]
        view_counts = dict(conn.execute(
            "SELECT sv.status_id, count(*) FROM status_views sv JOIN statuses s ON s.id = sv.status_id "
            "WHERE s.account_id = %s GROUP BY sv.status_id",
            (account_id,),
        ).fetchall())
        likes = {row[0]: (int(row[1]), bool(row[2])) for row in conn.execute(
            "SELECT status_id, count(*), bool_or(account_id = %s) FROM status_likes "
            "WHERE status_id = ANY(%s) GROUP BY status_id", (account_id, ids),
        ).fetchall()} if ids else {}
        comments = dict(conn.execute(
            "SELECT status_id, count(*) FROM status_comments WHERE status_id = ANY(%s) GROUP BY status_id",
            (ids,),
        ).fetchall()) if ids else {}
    mine, by_user = [], {}
    for row in rows:
        like_count, liked = likes.get(row[0], (0, False))
        item = {
            "id": row[0], "kind": row[5], "content": row[6], "at": row[7].isoformat(), "viewed": bool(row[8]),
            "likes": like_count, "liked": liked, "comments": int(comments.get(row[0], 0)),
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


JARVIS_CHAT_PROMPT = (
    "You are zynk_ai, a friendly and clear assistant. You are answering inside a chat between two friends, "
    "so keep it short: a few sentences at most. If the question asks what a word means, give its meaning, "
    "its part of speech and one short example. Use plain text, no markdown."
)


def ask_zynk(account_id: int, username: str, question: str) -> dict:
    """Brings Zynk into a chat: he answers the question, and both people see the answer."""
    clean = question.strip()
    if not clean:
        raise SocialError("Ask Zynk something after @Zynk.")
    if len(clean) > 800:
        raise SocialError("That question is too long for Zynk.")
    with db.connect() as conn:
        other = _account_id_for(conn, username)
        if not _are_friends(conn, account_id, other):
            raise SocialError("You can message people once you are friends.")
        if _blocked_either(conn, account_id, other):
            raise SocialError("You cannot message this person.")
    try:
        answer, _ = llm.generate([
            {"role": "system", "content": JARVIS_CHAT_PROMPT},
            {"role": "user", "content": clean},
        ])
    except Exception as exc:
        raise SocialError("zynk_ai could not answer just now. Try again.") from exc
    answer = (answer or "").strip()[:1500] or "I have no answer for that yet."
    with db.connect() as conn:
        row = conn.execute(
            "INSERT INTO direct_messages (sender_id, recipient_id, content, kind) VALUES (%s, %s, %s, 'bot') "
            "RETURNING id, created_at",
            (account_id, other, answer),
        ).fetchone()
    # The other person hears about Zynk's answer even when the app is closed.
    push.notify(other, "zynk_ai", answer[:140], url="/", tag=f"dm-{account_id}")
    return {"id": row[0], "mine": True, "text": answer, "at": row[1].isoformat(), "kind": "bot",
            "read": False, "reactions": []}


def _typing_key(conn, account_id: int, scope: str, ref: str) -> str:
    """The chat a typing signal belongs to: one key per DM pair, one per group."""
    if scope == "dm":
        other = _account_id_for(conn, ref)
        if not _are_friends(conn, account_id, other):
            raise SocialError("You can message people once you are friends.")
        low, high = sorted((account_id, other))
        return f"dm:{low}:{high}"
    if scope == "group":
        try:
            group_id = int(ref)
        except ValueError:
            raise SocialError("That group was not found.")
        member = conn.execute(
            "SELECT 1 FROM group_members WHERE group_id = %s AND account_id = %s", (group_id, account_id)
        ).fetchone()
        if not member:
            raise SocialError("You are not a member of this group.")
        return f"group:{group_id}"
    raise SocialError("Unknown chat.")


def set_typing(account_id: int, scope: str, ref: str) -> None:
    with db.connect() as conn:
        key = _typing_key(conn, account_id, scope, ref)
        conn.execute(
            "INSERT INTO typing (chat_key, account_id, updated_at) VALUES (%s, %s, now()) "
            "ON CONFLICT (chat_key, account_id) DO UPDATE SET updated_at = now()",
            (key, account_id),
        )


def who_typing(account_id: int, scope: str, ref: str) -> list[str]:
    """Names of the other people typing in this chat in the last few seconds."""
    with db.connect() as conn:
        key = _typing_key(conn, account_id, scope, ref)
        rows = conn.execute(
            "SELECT COALESCE(NULLIF(a.name, ''), a.username) FROM typing t JOIN accounts a ON a.id = t.account_id "
            "WHERE t.chat_key = %s AND t.account_id <> %s AND t.updated_at > now() - interval '4 seconds' "
            "ORDER BY t.updated_at",
            (key, account_id),
        ).fetchall()
    return [row[0] for row in rows]
