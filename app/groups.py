"""Group chats: a name, members who are your friends, and admins who can change the group.

Whoever creates a group is its first admin. Admins can rename it, add friends, remove members,
and make other people admins or take that back. A group always keeps at least one admin."""
from app import db, push
from app.social import SocialError, _account_id_for, _are_friends, check_content, quote_text, reactions_for

MAX_GROUP_NAME = 60
MAX_GROUP_TEXT = 2000
MAX_MEMBERS = 200


def _role(conn, group_id: int, account_id: int):
    row = conn.execute(
        "SELECT role FROM group_members WHERE group_id = %s AND account_id = %s", (group_id, account_id)
    ).fetchone()
    return row[0] if row else None


def _require_member(conn, group_id: int, account_id: int) -> str:
    role = _role(conn, group_id, account_id)
    if role is None:
        raise SocialError("You are not in this group.")
    return role


def _require_admin(conn, group_id: int, account_id: int) -> None:
    if _require_member(conn, group_id, account_id) != "admin":
        raise SocialError("Only admins can do that.")


def _clean_name(name: str) -> str:
    clean = name.strip()
    if not clean:
        raise SocialError("Give the group a name.")
    if len(clean) > MAX_GROUP_NAME:
        raise SocialError("That group name is too long.")
    return clean


def _member_names(conn, group_id: int) -> dict:
    return {row[0]: row[1] for row in conn.execute(
        "SELECT a.id, COALESCE(NULLIF(a.name, ''), a.username) FROM group_members gm "
        "JOIN accounts a ON a.id = gm.account_id WHERE gm.group_id = %s", (group_id,)
    ).fetchall()}


def _event(conn, group_id: int, sender_id, text: str) -> None:
    conn.execute(
        "INSERT INTO group_messages (group_id, sender_id, content, kind) VALUES (%s, %s, %s, 'event')",
        (group_id, sender_id, text),
    )


def create_group(account_id: int, name: str, usernames: list[str]) -> dict:
    clean = _clean_name(name)
    with db.connect() as conn:
        member_ids = []
        for username in dict.fromkeys(u.strip().lower() for u in usernames if u.strip()):
            other = _account_id_for(conn, username)
            if other == account_id:
                continue
            if not _are_friends(conn, account_id, other):
                raise SocialError(f"{username} is not your friend yet. Add them first.")
            member_ids.append(other)
        if len(member_ids) + 1 > MAX_MEMBERS:
            raise SocialError("A group can have up to 200 members.")
        group_id = conn.execute(
            "INSERT INTO groups (name, created_by) VALUES (%s, %s) RETURNING id", (clean, account_id)
        ).fetchone()[0]
        conn.execute(
            "INSERT INTO group_members (group_id, account_id, role) VALUES (%s, %s, 'admin')", (group_id, account_id)
        )
        for other in member_ids:
            conn.execute(
                "INSERT INTO group_members (group_id, account_id, role) VALUES (%s, %s, 'member')", (group_id, other)
            )
        _event(conn, group_id, account_id, "created the group")
    return {"id": group_id}


def list_groups(account_id: int) -> list[dict]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT g.id, g.name, gm.role, "
            "(SELECT count(*) FROM group_members x WHERE x.group_id = g.id), "
            "(SELECT gmsg.content FROM group_messages gmsg WHERE gmsg.group_id = g.id "
            "  ORDER BY gmsg.id DESC LIMIT 1), "
            "(SELECT gmsg.kind FROM group_messages gmsg WHERE gmsg.group_id = g.id "
            "  ORDER BY gmsg.id DESC LIMIT 1), "
            "(SELECT gmsg.created_at FROM group_messages gmsg WHERE gmsg.group_id = g.id "
            "  ORDER BY gmsg.id DESC LIMIT 1) "
            "FROM group_members gm JOIN groups g ON g.id = gm.group_id "
            "WHERE gm.account_id = %s ORDER BY 7 DESC NULLS LAST, g.id DESC",
            (account_id,),
        ).fetchall()
    keys = [f"group:{r[0]}" for r in rows]
    with db.connect() as conn:
        typing_rows = conn.execute(
            "SELECT DISTINCT chat_key FROM typing WHERE chat_key = ANY(%s) AND account_id <> %s "
            "AND updated_at > now() - interval '4 seconds'",
            (keys, account_id),
        ).fetchall() if keys else []
    typing_now = {row[0] for row in typing_rows}
    return [
        {"id": r[0], "name": r[1], "my_role": r[2], "members": int(r[3]),
         "last": {"image": "Photo", "video": "Video", "voice": "Voice note", "event": ""}.get(r[5], r[4]),
         "at": r[6].isoformat() if r[6] else None,
         "typing": f"group:{r[0]}" in typing_now}
        for r in rows
    ]


def get_group(account_id: int, group_id: int) -> dict:
    with db.connect() as conn:
        my_role = _require_member(conn, group_id, account_id)
        info = conn.execute("SELECT id, name, created_by FROM groups WHERE id = %s", (group_id,)).fetchone()
        if not info:
            raise SocialError("That group no longer exists.")
        members = conn.execute(
            "SELECT a.id, a.username, a.name, a.avatar, gm.role FROM group_members gm "
            "JOIN accounts a ON a.id = gm.account_id WHERE gm.group_id = %s "
            "ORDER BY (gm.role = 'admin') DESC, a.username",
            (group_id,),
        ).fetchall()
    return {
        "id": info[0], "name": info[1], "my_role": my_role, "my_id": account_id,
        "members": [{"id": m[0], "username": m[1], "name": m[2], "avatar": m[3], "role": m[4]} for m in members],
    }


def rename_group(account_id: int, group_id: int, name: str) -> None:
    clean = _clean_name(name)
    with db.connect() as conn:
        _require_admin(conn, group_id, account_id)
        conn.execute("UPDATE groups SET name = %s WHERE id = %s", (clean, group_id))
        _event(conn, group_id, account_id, f"changed the group name to {clean}")


def add_member(account_id: int, group_id: int, username: str) -> None:
    with db.connect() as conn:
        _require_admin(conn, group_id, account_id)
        other = _account_id_for(conn, username)
        if not _are_friends(conn, account_id, other):
            raise SocialError("You can only add your friends to a group.")
        if _role(conn, group_id, other) is not None:
            raise SocialError(f"{username} is already in this group.")
        count = conn.execute("SELECT count(*) FROM group_members WHERE group_id = %s", (group_id,)).fetchone()[0]
        if count >= MAX_MEMBERS:
            raise SocialError("A group can have up to 200 members.")
        conn.execute(
            "INSERT INTO group_members (group_id, account_id, role) VALUES (%s, %s, 'member')", (group_id, other)
        )
        names = _member_names(conn, group_id)
        _event(conn, group_id, account_id, f"added {names.get(other, username)}")


def remove_member(account_id: int, group_id: int, username: str) -> None:
    with db.connect() as conn:
        _require_admin(conn, group_id, account_id)
        other = _account_id_for(conn, username)
        if other == account_id:
            raise SocialError("Use Leave group to leave.")
        if _role(conn, group_id, other) is None:
            raise SocialError(f"{username} is not in this group.")
        names = _member_names(conn, group_id)
        conn.execute("DELETE FROM group_members WHERE group_id = %s AND account_id = %s", (group_id, other))
        _event(conn, group_id, account_id, f"removed {names.get(other, username)}")


def set_role(account_id: int, group_id: int, username: str, role: str) -> None:
    if role not in ("admin", "member"):
        raise SocialError("Choose admin or member.")
    with db.connect() as conn:
        _require_admin(conn, group_id, account_id)
        other = _account_id_for(conn, username)
        current = _role(conn, group_id, other)
        if current is None:
            raise SocialError(f"{username} is not in this group.")
        if current == role:
            return
        if role == "member":
            admins = conn.execute(
                "SELECT count(*) FROM group_members WHERE group_id = %s AND role = 'admin'", (group_id,)
            ).fetchone()[0]
            if admins <= 1:
                raise SocialError("A group needs at least one admin.")
        conn.execute(
            "UPDATE group_members SET role = %s WHERE group_id = %s AND account_id = %s", (role, group_id, other)
        )
        names = _member_names(conn, group_id)
        verb = "made {} an admin" if role == "admin" else "removed {} as admin"
        _event(conn, group_id, account_id, verb.format(names.get(other, username)))


def leave_group(account_id: int, group_id: int) -> None:
    with db.connect() as conn:
        role = _require_member(conn, group_id, account_id)
        conn.execute("DELETE FROM group_members WHERE group_id = %s AND account_id = %s", (group_id, account_id))
        left = conn.execute("SELECT count(*) FROM group_members WHERE group_id = %s", (group_id,)).fetchone()[0]
        if left == 0:
            conn.execute("DELETE FROM groups WHERE id = %s", (group_id,))
            return
        if role == "admin":
            admins = conn.execute(
                "SELECT count(*) FROM group_members WHERE group_id = %s AND role = 'admin'", (group_id,)
            ).fetchone()[0]
            if admins == 0:  # hand the group to the longest-standing member
                conn.execute(
                    "UPDATE group_members SET role = 'admin' WHERE group_id = %s AND account_id = ("
                    " SELECT account_id FROM group_members WHERE group_id = %s ORDER BY joined_at, account_id LIMIT 1)",
                    (group_id, group_id),
                )
        _event(conn, group_id, account_id, "left the group")


def group_messages(account_id: int, group_id: int) -> list[dict]:
    with db.connect() as conn:
        _require_member(conn, group_id, account_id)
        rows = conn.execute(
            "SELECT m.id, m.sender_id, COALESCE(NULLIF(a.name, ''), a.username), m.content, m.kind, m.created_at, "
            "m.reply_name, m.reply_text, m.edited_at, a.username "
            "FROM group_messages m LEFT JOIN accounts a ON a.id = m.sender_id "
            "WHERE m.group_id = %s ORDER BY m.id DESC LIMIT 200",
            (group_id,),
        ).fetchall()
        reacts = reactions_for(conn, "group", [r[0] for r in rows], account_id)
    return [
        {"id": r[0], "mine": r[1] == account_id, "sender": r[2] or "Someone", "text": "" if r[4] == "deleted" else r[3],
         "kind": r[4], "at": r[5].isoformat(), "reactions": reacts.get(r[0], []),
         "reply": {"name": r[6], "text": r[7]} if r[6] else None, "edited": r[8] is not None,
         "sender_username": r[9]}
        for r in reversed(rows)
    ]


def send_group_message(account_id: int, group_id: int, text: str, kind: str = "text", reply_to: int | None = None) -> dict:
    with db.connect() as conn:
        _require_member(conn, group_id, account_id)
        clean = check_content(conn, account_id, kind, text, max_text=MAX_GROUP_TEXT)
        reply_name, reply_text = None, None
        if reply_to:
            quoted = conn.execute(
                "SELECT COALESCE(NULLIF(a.name, ''), a.username, 'Someone'), m.content, m.kind FROM group_messages m "
                "LEFT JOIN accounts a ON a.id = m.sender_id WHERE m.id = %s AND m.group_id = %s",
                (reply_to, group_id),
            ).fetchone()
            if quoted:
                reply_name, reply_text = quoted[0], quote_text(quoted[2], quoted[1])
        row = conn.execute(
            "INSERT INTO group_messages (group_id, sender_id, content, kind, reply_name, reply_text) "
            "VALUES (%s, %s, %s, %s, %s, %s) RETURNING id, created_at",
            (group_id, account_id, clean, kind, reply_name, reply_text),
        ).fetchone()
        sender = conn.execute(
            "SELECT COALESCE(NULLIF(name, ''), username) FROM accounts WHERE id = %s", (account_id,)
        ).fetchone()[0]
        group_name = conn.execute("SELECT name FROM groups WHERE id = %s", (group_id,)).fetchone()[0]
        others = [r[0] for r in conn.execute(
            "SELECT account_id FROM group_members WHERE group_id = %s AND account_id <> %s", (group_id, account_id)
        ).fetchall()]
    label = {"voice": "Voice note", "image": "Photo", "video": "Video"}.get(kind, clean)
    for other in others:
        push.notify(other, group_name, f"{sender}: {label}", url="/", tag=f"group-{group_id}")
    return {"id": row[0], "mine": True, "sender": sender, "text": clean, "kind": kind,
            "at": row[1].isoformat(), "reactions": [],
            "reply": {"name": reply_name, "text": reply_text} if reply_name else None}


def edit_group_message(account_id: int, message_id: int, text: str) -> dict:
    """Changes the text of a message you sent in a group. Only text messages can be edited."""
    with db.connect() as conn:
        row = conn.execute("SELECT group_id, sender_id, kind FROM group_messages WHERE id = %s", (message_id,)).fetchone()
        if not row:
            raise SocialError("That message is gone.")
        _require_member(conn, row[0], account_id)
        if row[1] != account_id:
            raise SocialError("You can only edit your own messages.")
        if row[2] != "text":
            raise SocialError("Only text messages can be edited.")
        clean = check_content(conn, account_id, "text", text, max_text=MAX_GROUP_TEXT)
        conn.execute("UPDATE group_messages SET content = %s, edited_at = now() WHERE id = %s", (clean, message_id))
    return {"id": message_id, "text": clean, "edited": True}


def delete_group_message(account_id: int, message_id: int) -> dict:
    """Deletes a group message for everyone. The sender or a group admin can do it."""
    with db.connect() as conn:
        row = conn.execute("SELECT group_id, sender_id FROM group_messages WHERE id = %s", (message_id,)).fetchone()
        if not row:
            raise SocialError("That message is gone.")
        role = _require_member(conn, row[0], account_id)
        if row[1] != account_id and role != "admin":
            raise SocialError("You can only delete your own messages.")
        conn.execute(
            "UPDATE group_messages SET kind = 'deleted', content = '', deleted_at = now(), "
            "reply_name = NULL, reply_text = NULL WHERE id = %s",
            (message_id,),
        )
    return {"id": message_id, "deleted": True}
