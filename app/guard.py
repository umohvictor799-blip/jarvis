"""Limits on repeated sign-in, sign-up, Google sign-in and reset attempts, so passwords and reset codes
cannot be guessed in bulk. Counts live in the database, so every server instance shares them.

If the database is unavailable the check lets the request through: the sign-in itself needs the
database anyway, and a counter outage should not lock everyone out."""

from fastapi import HTTPException

from app import db

LIMIT_MESSAGE = "Too many attempts. Wait a few minutes and try again."


class _Blocked(Exception):
    pass


def client_ip(http) -> str:
    forwarded = (http.headers.get("x-forwarded-for") or "").split(",")[0].strip()
    return (forwarded or (http.client.host if http.client else "") or "unknown")[:64]


def _count(conn, bucket: str, minutes: int) -> int:
    return conn.execute(
        "SELECT count(*) FROM auth_attempts WHERE bucket = %s AND at > now() - make_interval(mins => %s)",
        (bucket, minutes),
    ).fetchone()[0]


def attempt(counted=(), watched=()) -> None:
    """Refuses (HTTP 429) when a bucket is already full, otherwise counts this attempt in each `counted` bucket.

    Each rule is (bucket, max_hits, window_minutes). `watched` rules are checked but not counted here;
    they hold recent failures, which are added with `failure`."""
    try:
        blocked = False
        with db.connect() as conn:
            conn.execute("DELETE FROM auth_attempts WHERE at < now() - interval '2 days'")
            for bucket, limit, minutes in list(counted) + list(watched):
                if _count(conn, bucket, minutes) >= limit:
                    blocked = True
                    break
            if not blocked:
                for bucket, _limit, _minutes in counted:
                    conn.execute("INSERT INTO auth_attempts (bucket) VALUES (%s)", (bucket,))
        if blocked:
            raise _Blocked()
    except _Blocked:
        raise HTTPException(status_code=429, detail=LIMIT_MESSAGE)
    except Exception:
        return  # fail open: see the module note


def failure(bucket: str) -> None:
    """Records one failed attempt (wrong password, wrong code). Never raises."""
    try:
        with db.connect() as conn:
            conn.execute("INSERT INTO auth_attempts (bucket) VALUES (%s)", (bucket,))
    except Exception:
        return
