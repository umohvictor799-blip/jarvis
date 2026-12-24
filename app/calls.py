"""Live calls between friends: ringing, answering, ending, and relaying the WebRTC signals that join two phones."""

import json

from app import db, push, social
from app.social import SocialError

RING_SECONDS = 45      # an unanswered call stops ringing after this long
STALE_SECONDS = 60     # a call nobody has checked on for this long is over
MAX_PAYLOAD = 20_000   # a connection description or network candidate is small


def _expire(conn) -> None:
    """Ends calls that rang out or whose people stopped checking in."""
    conn.execute(
        "UPDATE calls SET status = 'missed', ended_at = now() WHERE status = 'ringing' "
        "AND created_at < now() - make_interval(secs => %s)",
        (RING_SECONDS,),
    )
    conn.execute(
        "UPDATE calls SET status = 'ended', ended_at = now() WHERE status = 'active' "
        "AND touched_at < now() - make_interval(secs => %s)",
        (STALE_SECONDS,),
    )


def _card(conn, account_id: int) -> dict:
    row = conn.execute("SELECT id, username, name, avatar FROM accounts WHERE id = %s", (account_id,)).fetchone()
    return {"id": row[0], "username": row[1], "name": row[2] or row[1], "avatar": row[3]}


def _view(conn, row) -> dict:
    return {
        "id": row[0], "video": bool(row[1]), "status": row[2],
        "caller": _card(conn, row[3]), "callee": _card(conn, row[4]),
    }


def _load(conn, call_id: int):
    return conn.execute(
        "SELECT id, video, status, caller_id, callee_id FROM calls WHERE id = %s", (call_id,)
    ).fetchone()


def _busy(conn, account_id: int) -> bool:
    return bool(conn.execute(
        "SELECT 1 FROM calls WHERE status IN ('ringing', 'active') AND (caller_id = %s OR callee_id = %s) LIMIT 1",
        (account_id, account_id),
    ).fetchone())


def start(account_id: int, username: str, video: bool) -> dict:
    with db.connect() as conn:
        _expire(conn)
        other = social._account_id_for(conn, username)
        if not social._are_friends(conn, account_id, other):
            raise SocialError("You can call people once you are friends.")
        if social._blocked_either(conn, account_id, other):
            raise SocialError("You cannot call this person.")
        if _busy(conn, account_id):
            raise SocialError("You are already on a call.")
        if _busy(conn, other):
            raise SocialError("They are on another call right now.")
        row = conn.execute(
            "INSERT INTO calls (caller_id, callee_id, video, status) VALUES (%s, %s, %s, 'ringing') "
            "RETURNING id, video, status, caller_id, callee_id",
            (account_id, other, bool(video)),
        ).fetchone()
        view = _view(conn, row)
        caller_name = view["caller"]["name"]
    kind = "Video call" if video else "Voice call"
    push.notify(other, f"Incoming {kind.lower()}", f"{caller_name} is calling you", url="/", tag=f"call-{view['id']}")
    return view


def state(account_id: int) -> dict:
    """What this person should show right now: a call ringing for them, and their own call in progress."""
    with db.connect() as conn:
        _expire(conn)
        incoming = conn.execute(
            "SELECT id, video, status, caller_id, callee_id FROM calls WHERE callee_id = %s AND status = 'ringing' "
            "ORDER BY id DESC LIMIT 1", (account_id,),
        ).fetchone()
        mine = conn.execute(
            "SELECT id, video, status, caller_id, callee_id FROM calls WHERE status IN ('ringing', 'active') "
            "AND (caller_id = %s OR callee_id = %s) ORDER BY id DESC LIMIT 1", (account_id, account_id),
        ).fetchone()
        if mine and mine[2] == "active":
            conn.execute("UPDATE calls SET touched_at = now() WHERE id = %s", (mine[0],))
        return {
            "incoming": _view(conn, incoming) if incoming else None,
            "current": _view(conn, mine) if mine else None,
        }


def _participant(row, account_id: int) -> bool:
    return row is not None and account_id in (row[3], row[4])


def accept(account_id: int, call_id: int) -> dict:
    with db.connect() as conn:
        _expire(conn)
        row = _load(conn, call_id)
        if not row or row[4] != account_id:
            raise SocialError("This call is not for you.")
        if row[2] != "ringing":
            raise SocialError("This call is no longer ringing.")
        conn.execute(
            "UPDATE calls SET status = 'active', answered_at = now(), touched_at = now() WHERE id = %s", (call_id,)
        )
        return _view(conn, _load(conn, call_id))


def decline(account_id: int, call_id: int) -> dict:
    with db.connect() as conn:
        row = _load(conn, call_id)
        if not row or row[4] != account_id:
            raise SocialError("This call is not for you.")
        if row[2] == "ringing":
            conn.execute("UPDATE calls SET status = 'declined', ended_at = now() WHERE id = %s", (call_id,))
        return {"ok": True}


def end(account_id: int, call_id: int) -> dict:
    with db.connect() as conn:
        row = _load(conn, call_id)
        if not _participant(row, account_id):
            raise SocialError("This call is not yours.")
        if row[2] in ("ringing", "active"):
            # The caller hanging up while it rings is a cancelled call; anything else is an ended call.
            status = "cancelled" if row[2] == "ringing" and row[3] == account_id else "ended"
            conn.execute("UPDATE calls SET status = %s, ended_at = now() WHERE id = %s", (status, call_id))
            other = row[4] if row[3] == account_id else row[3]
            conn.execute(
                "INSERT INTO call_signals (call_id, to_account, kind, payload) VALUES (%s, %s, 'end', '')",
                (call_id, other),
            )
    return {"ok": True}


def signal(account_id: int, call_id: int, kind: str, payload: str) -> dict:
    if kind not in ("offer", "answer", "ice"):
        raise SocialError("That signal is not known.")
    if len(payload) > MAX_PAYLOAD:
        raise SocialError("That signal is too large.")
    with db.connect() as conn:
        row = _load(conn, call_id)
        if not _participant(row, account_id) or row[2] != "active":
            raise SocialError("This call is not active.")
        other = row[4] if row[3] == account_id else row[3]
        conn.execute(
            "INSERT INTO call_signals (call_id, to_account, kind, payload) VALUES (%s, %s, %s, %s)",
            (call_id, other, kind, payload),
        )
        conn.execute("UPDATE calls SET touched_at = now() WHERE id = %s", (call_id,))
    return {"ok": True}


def poll(account_id: int, call_id: int, after: int) -> dict:
    """The signals sent to this person after the last one they have, and the call's status."""
    with db.connect() as conn:
        _expire(conn)
        row = _load(conn, call_id)
        if not _participant(row, account_id):
            raise SocialError("This call is not yours.")
        rows = conn.execute(
            "SELECT id, kind, payload FROM call_signals WHERE call_id = %s AND to_account = %s AND id > %s "
            "ORDER BY id LIMIT 200", (call_id, account_id, int(after)),
        ).fetchall()
        if row[2] == "active":
            conn.execute("UPDATE calls SET touched_at = now() WHERE id = %s", (call_id,))
    return {
        "status": _load_status(call_id),
        "signals": [{"id": r[0], "kind": r[1], "payload": r[2]} for r in rows],
    }


def _load_status(call_id: int) -> str:
    with db.connect() as conn:
        return conn.execute("SELECT status FROM calls WHERE id = %s", (call_id,)).fetchone()[0]
