"""Group calls: anyone in a group can join its call at any time, and leave whenever they like.

A group has at most one call running at once. People in the call stay in it while they keep
checking in; someone who stops checking in for a minute is taken out, and the call ends when
nobody is left. Calls are not rung: they are open to every member of the group."""

from app import db
from app.groups import _require_member
from app.social import SocialError

STALE_SECONDS = 60    # a person who has not checked in for this long has left
MAX_IN_CALL = 6       # the phones connect to each other directly, so the room stays small
MAX_PAYLOAD = 20_000


def _expire(conn, group_id: int) -> None:
    conn.execute(
        "DELETE FROM group_call_members WHERE seen_at < now() - make_interval(secs => %s) "
        "AND call_id IN (SELECT id FROM group_calls WHERE group_id = %s AND ended_at IS NULL)",
        (STALE_SECONDS, group_id),
    )
    conn.execute(
        "UPDATE group_calls SET ended_at = now() WHERE group_id = %s AND ended_at IS NULL "
        "AND NOT EXISTS (SELECT 1 FROM group_call_members m WHERE m.call_id = group_calls.id)",
        (group_id,),
    )


def _active(conn, group_id: int):
    return conn.execute(
        "SELECT id, video FROM group_calls WHERE group_id = %s AND ended_at IS NULL ORDER BY id DESC LIMIT 1",
        (group_id,),
    ).fetchone()


def _members(conn, call_id: int) -> list[dict]:
    rows = conn.execute(
        "SELECT a.id, a.username, a.name, a.avatar FROM group_call_members m "
        "JOIN accounts a ON a.id = m.account_id WHERE m.call_id = %s ORDER BY m.joined_at, a.id",
        (call_id,),
    ).fetchall()
    return [{"id": r[0], "username": r[1], "name": r[2] or r[1], "avatar": r[3]} for r in rows]


def _view(conn, call_row) -> dict | None:
    if not call_row:
        return None
    return {"id": call_row[0], "video": bool(call_row[1]), "members": _members(conn, call_row[0])}


def state(account_id: int, group_id: int) -> dict:
    """The call running in this group right now (or None), and whether this person is in it."""
    with db.connect() as conn:
        _require_member(conn, group_id, account_id)
        _expire(conn, group_id)
        view = _view(conn, _active(conn, group_id))
        if view:
            conn.execute(
                "UPDATE group_call_members SET seen_at = now() WHERE call_id = %s AND account_id = %s",
                (view["id"], account_id),
            )
            view["joined"] = any(m["id"] == account_id for m in view["members"])
        return {"call": view}


def join(account_id: int, group_id: int, video: bool) -> dict:
    with db.connect() as conn:
        _require_member(conn, group_id, account_id)
        _expire(conn, group_id)
        row = _active(conn, group_id)
        if not row:
            row = conn.execute(
                "INSERT INTO group_calls (group_id, video, created_by) VALUES (%s, %s, %s) RETURNING id, video",
                (group_id, bool(video), account_id),
            ).fetchone()
        count = conn.execute("SELECT COUNT(*) FROM group_call_members WHERE call_id = %s", (row[0],)).fetchone()[0]
        already = conn.execute(
            "SELECT 1 FROM group_call_members WHERE call_id = %s AND account_id = %s", (row[0], account_id)
        ).fetchone()
        if not already and count >= MAX_IN_CALL:
            raise SocialError(f"This call is full. Up to {MAX_IN_CALL} people can be in a group call.")
        conn.execute(
            "INSERT INTO group_call_members (call_id, account_id) VALUES (%s, %s) "
            "ON CONFLICT (call_id, account_id) DO UPDATE SET seen_at = now()",
            (row[0], account_id),
        )
        view = _view(conn, row)
        view["joined"] = True
        return {"call": view}


def leave(account_id: int, group_id: int) -> dict:
    with db.connect() as conn:
        _require_member(conn, group_id, account_id)
        row = _active(conn, group_id)
        if row:
            conn.execute(
                "DELETE FROM group_call_members WHERE call_id = %s AND account_id = %s", (row[0], account_id)
            )
            conn.execute(
                "UPDATE group_calls SET ended_at = now() WHERE id = %s AND NOT EXISTS "
                "(SELECT 1 FROM group_call_members WHERE call_id = %s)", (row[0], row[0]),
            )
            conn.execute(
                "DELETE FROM group_call_signals WHERE call_id = %s AND (from_account = %s OR to_account = %s)",
                (row[0], account_id, account_id),
            )
        return {"ok": True}


def _in_call(conn, call_id: int, account_id: int) -> bool:
    return bool(conn.execute(
        "SELECT 1 FROM group_call_members WHERE call_id = %s AND account_id = %s", (call_id, account_id)
    ).fetchone())


def signal(account_id: int, call_id: int, to_account: int, kind: str, payload: str) -> dict:
    if kind not in ("offer", "answer", "ice"):
        raise SocialError("That is not a call signal.")
    if len(payload) > MAX_PAYLOAD:
        raise SocialError("That signal is too large.")
    with db.connect() as conn:
        if not _in_call(conn, call_id, account_id) or not _in_call(conn, call_id, to_account):
            raise SocialError("Both people must be in the call.")
        conn.execute(
            "INSERT INTO group_call_signals (call_id, from_account, to_account, kind, payload) VALUES (%s, %s, %s, %s, %s)",
            (call_id, account_id, to_account, kind, payload),
        )
    return {"ok": True}


def poll(account_id: int, call_id: int, after: int) -> dict:
    """The people in the call, the signals addressed to this person since `after`, and whether the call is still on."""
    with db.connect() as conn:
        row = conn.execute("SELECT id, group_id, video, ended_at FROM group_calls WHERE id = %s", (call_id,)).fetchone()
        if not row or not _in_call(conn, call_id, account_id):
            return {"ended": True, "members": [], "signals": []}
        conn.execute(
            "UPDATE group_call_members SET seen_at = now() WHERE call_id = %s AND account_id = %s", (call_id, account_id)
        )
        _expire(conn, row[1])
        if row[3] is not None:
            return {"ended": True, "members": [], "signals": []}
        signals = conn.execute(
            "SELECT id, from_account, kind, payload FROM group_call_signals "
            "WHERE call_id = %s AND to_account = %s AND id > %s ORDER BY id LIMIT 200",
            (call_id, account_id, after),
        ).fetchall()
        return {
            "ended": False,
            "members": _members(conn, call_id),
            "signals": [{"id": s[0], "from": s[1], "kind": s[2], "payload": s[3]} for s in signals],
        }
