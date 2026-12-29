"""Zynk DOM: the admin view of the app. Counts, logins, activity and places.

It never reads message text, status content or comments. Only counts, names, usernames,
times, devices and places are shown. Access is by the DOM_KEY environment variable."""

import datetime
import hmac
import urllib.parse
import os

from fastapi import HTTPException

from app import accounts, db

# Every row of activity, from the tables that already keep a time. No content columns.
ACTIVITY_SQL = """
WITH activity AS (
    SELECT sender_id AS account_id, created_at AS at, 'dm' AS kind FROM direct_messages
    UNION ALL SELECT sender_id, created_at, 'group' FROM group_messages WHERE sender_id IS NOT NULL
    UNION ALL SELECT account_id, created_at, 'status' FROM statuses
    UNION ALL SELECT account_id, created_at, 'comment' FROM status_comments
    UNION ALL SELECT account_id, created_at, 'like' FROM status_likes
    UNION ALL SELECT requester_id, created_at, 'friend_request' FROM friendships
    UNION ALL SELECT blocker_id, created_at, 'block' FROM user_blocks
    UNION ALL SELECT account_id, joined_at, 'group_join' FROM group_members
    UNION ALL SELECT account_id, created_at, 'login' FROM sessions
)
"""

ACTIVE_NOW = "interval '2 minutes'"


def check_key(given: str | None) -> None:
    # ZYNK_DOM is the name the key now has in the server environment; DOM_KEY is still read so an older setup keeps working.
    expected = (os.environ.get("ZYNK_DOM") or os.environ.get("DOM_KEY") or "").strip()
    if not expected:
        raise HTTPException(status_code=503, detail="Zynk DOM is not set up. Add ZYNK_DOM in the server environment.")
    if not given or not hmac.compare_digest(given.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Wrong key.")


def _place_from_headers(http) -> tuple[str, str, str, float | None, float | None]:
    """City, region, country and the approximate coordinates Vercel adds to each request. Empty or None when absent.

    IP locations are approximate: usually the city centre, often tens of kilometres from the person."""
    def header(name: str) -> str:
        return urllib.parse.unquote((http.headers.get(name) or "").strip())[:80]
    def number(name: str) -> float | None:
        try:
            return float(header(name))
        except ValueError:
            return None
    return (header("x-vercel-ip-city"), header("x-vercel-ip-country-region"), header("x-vercel-ip-country"),
            number("x-vercel-ip-latitude"), number("x-vercel-ip-longitude"))


def record_session(token: str, http, via: str) -> None:
    """Keeps where and how a sign-in happened, next to its session. Never raises."""
    try:
        forwarded = (http.headers.get("x-forwarded-for") or "").split(",")[0].strip()
        ip = (forwarded or (http.client.host if http.client else "") or "")[:64]
        agent = (http.headers.get("user-agent") or "")[:300]
        city, region, country, lat, lng = _place_from_headers(http)
        with db.connect() as conn:
            conn.execute(
                "UPDATE sessions SET ip = %s, user_agent = %s, via = %s, city = %s, region = %s, country = %s,"
                " lat = %s, lng = %s WHERE token_hash = %s",
                (ip, agent, via, city, region, country, lat, lng, accounts._token_hash(token)),
            )
    except Exception:
        return


def _rows(conn, sql: str, params: tuple = ()) -> list[tuple]:
    return conn.execute(sql, params).fetchall()


def _iso(value):
    return value.isoformat() if value is not None else None


def _device(agent: str) -> tuple[str, str]:
    """Browser and operating system from a user agent string, in plain words."""
    a = agent or ""
    low = a.lower()
    if "edg/" in low: browser = "Edge"
    elif "opr/" in low or "opera" in low: browser = "Opera"
    elif "firefox/" in low: browser = "Firefox"
    elif "chrome/" in low or "crios/" in low: browser = "Chrome"
    elif "safari/" in low: browser = "Safari"
    elif a: browser = "Other"
    else: browser = "Unknown"
    if "android" in low: os_name = "Android"
    elif "iphone" in low or "ipad" in low or "ios" in low: os_name = "iOS"
    elif "windows" in low: os_name = "Windows"
    elif "mac os" in low or "macintosh" in low: os_name = "macOS"
    elif "linux" in low: os_name = "Linux"
    elif a: os_name = "Other"
    else: os_name = "Unknown"
    return browser, os_name


def _count_by(items: list[str]) -> list[dict]:
    counts: dict[str, int] = {}
    for item in items:
        counts[item] = counts.get(item, 0) + 1
    return [{"name": k, "count": v} for k, v in sorted(counts.items(), key=lambda kv: -kv[1])]


def snapshot() -> dict:
    with db.connect() as conn:
        totals_row = conn.execute(
            ACTIVITY_SQL + """
            SELECT
              (SELECT count(*) FROM accounts),
              (SELECT count(*) FROM accounts WHERE created_at > now() - interval '7 days'),
              (SELECT count(*) FROM accounts WHERE created_at >= date_trunc('day', now())),
              (SELECT count(*) FROM presence WHERE last_seen > now() - """ + ACTIVE_NOW + """),
              (SELECT count(DISTINCT account_id) FROM activity WHERE at >= date_trunc('day', now())),
              (SELECT count(*) FROM activity WHERE kind = 'login' AND at >= date_trunc('day', now())),
              (SELECT count(*) FROM activity WHERE kind = 'login' AND at > now() - interval '7 days'),
              (SELECT count(*) FROM activity WHERE kind IN ('dm','group') AND at >= date_trunc('day', now())),
              (SELECT count(*) FROM activity WHERE kind = 'status' AND at >= date_trunc('day', now())),
              (SELECT count(*) FROM groups),
              (SELECT count(*) FROM friendships WHERE status = 'accepted'),
              (SELECT count(*) FROM user_blocks),
              (SELECT count(*) FROM push_subscriptions),
              (SELECT count(*) FROM locations WHERE shared)
            """
        ).fetchone()
        keys = ["accounts", "new_7d", "new_today", "online_now", "active_today", "logins_today", "logins_7d",
                "messages_today", "statuses_today", "groups", "friendships", "blocks", "devices", "sharing_location"]
        totals = dict(zip(keys, [int(v) for v in totals_row]))

        days = _rows(conn, ACTIVITY_SQL + """
            SELECT d.day_start, count(a.kind) FILTER (WHERE a.kind = 'login'),
                   count(a.kind) FILTER (WHERE a.kind IN ('dm','group','status','comment','like')),
                   count(DISTINCT a.account_id)
            FROM generate_series(0, 13) AS g(n)
            CROSS JOIN LATERAL (SELECT date_trunc('day', now()) - (g.n || ' days')::interval AS day_start) d
            LEFT JOIN activity a ON a.at >= d.day_start AND a.at < d.day_start + interval '1 day'
            GROUP BY d.day_start ORDER BY d.day_start
        """)
        signups = dict(_rows(conn, """
            SELECT date_trunc('day', created_at), count(*) FROM accounts
            WHERE created_at > now() - interval '14 days' GROUP BY 1
        """))
        series = {
            "days": [_iso(r[0]) for r in days],
            "logins": [int(r[1]) for r in days],
            "activity": [int(r[2]) for r in days],
            "active_people": [int(r[3]) for r in days],
            "signups": [int(signups.get(r[0], 0)) for r in days],
        }

        mix = {k: int(v) for k, v in _rows(conn, ACTIVITY_SQL + """
            SELECT kind, count(*) FROM activity WHERE at > now() - interval '7 days' GROUP BY kind
        """)}

        presence = _rows(conn, """
            SELECT
              count(*) FILTER (WHERE p.last_seen > now() - interval '2 minutes'),
              count(*) FILTER (WHERE p.last_seen <= now() - interval '2 minutes' AND p.last_seen > now() - interval '60 minutes'),
              count(*) FILTER (WHERE p.last_seen IS NULL OR p.last_seen <= now() - interval '60 minutes')
            FROM accounts a LEFT JOIN presence p ON p.account_id = a.id
        """)[0]
        presence_mix = {"online": int(presence[0]), "away": int(presence[1]), "offline": int(presence[2])}

        methods = [{"name": r[0], "count": int(r[1])} for r in _rows(conn, """
            SELECT COALESCE(via, 'password'), count(*) FROM sessions
            WHERE created_at > now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC
        """)]

        agents = [r[0] or "" for r in _rows(conn, """
            SELECT user_agent FROM sessions WHERE created_at > now() - interval '30 days' ORDER BY created_at DESC LIMIT 2000
        """)]
        browsers = _count_by([_device(a)[0] for a in agents])
        systems = _count_by([_device(a)[1] for a in agents])

        places = [{"name": r[0], "count": int(r[1])} for r in _rows(conn, """
            SELECT label, count(*) FROM locations WHERE shared AND label <> '' GROUP BY label ORDER BY 2 DESC LIMIT 10
        """)]
        map_points = [
            {"username": r[0], "name": r[1], "lat": r[2], "lng": r[3], "label": r[4], "updated_at": _iso(r[5]),
             "online": bool(r[6])}
            for r in _rows(conn, """
                SELECT a.username, a.name, l.lat, l.lng, l.label, l.updated_at,
                       COALESCE(p.last_seen > now() - interval '2 minutes', false)
                FROM locations l JOIN accounts a ON a.id = l.account_id
                LEFT JOIN presence p ON p.account_id = a.id
                WHERE l.shared ORDER BY l.updated_at DESC LIMIT 500
            """)
        ]

        users = [
            {
                "id": r[0], "username": r[1], "name": r[2], "joined": _iso(r[3]), "last_seen": _iso(r[4]),
                "online": bool(r[5]), "logins": int(r[6]), "last_login": _iso(r[7]),
                "messages": int(r[8]), "statuses": int(r[9]), "friends": int(r[10]), "groups": int(r[11]),
                "blocks": int(r[12]), "devices": int(r[13]), "place": r[14] or "", "lat": r[15], "lng": r[16],
                "location_at": _iso(r[17]), "sharing": bool(r[18]),
            }
            for r in _rows(conn, ACTIVITY_SQL + """
                SELECT a.id, a.username, a.name, a.created_at, p.last_seen,
                       COALESCE(p.last_seen > now() - interval '2 minutes', false),
                       (SELECT count(*) FROM activity x WHERE x.account_id = a.id AND x.kind = 'login'),
                       (SELECT max(x.at) FROM activity x WHERE x.account_id = a.id AND x.kind = 'login'),
                       (SELECT count(*) FROM activity x WHERE x.account_id = a.id AND x.kind IN ('dm','group')),
                       (SELECT count(*) FROM activity x WHERE x.account_id = a.id AND x.kind = 'status'),
                       (SELECT count(*) FROM friendships f WHERE f.status = 'accepted' AND (f.requester_id = a.id OR f.addressee_id = a.id)),
                       (SELECT count(*) FROM group_members gm WHERE gm.account_id = a.id),
                       (SELECT count(*) FROM user_blocks ub WHERE ub.blocker_id = a.id),
                       (SELECT count(*) FROM push_subscriptions ps WHERE ps.account_id = a.id),
                       l.label, l.lat, l.lng, l.updated_at, COALESCE(l.shared, false)
                FROM accounts a
                LEFT JOIN presence p ON p.account_id = a.id
                LEFT JOIN locations l ON l.account_id = a.id
                ORDER BY a.created_at DESC LIMIT 1000
            """)
        ]

        logins = [
            {"at": _iso(r[0]), "username": r[1], "name": r[2], "ip": r[3] or "", "agent": r[4] or "",
             "via": r[5] or "password", "city": r[6] or "", "region": r[7] or "", "country": r[8] or ""}
            for r in _rows(conn, """
                SELECT s.created_at, a.username, a.name, s.ip, s.user_agent, s.via, s.city, s.region, s.country
                FROM sessions s JOIN accounts a ON a.id = s.account_id
                ORDER BY s.created_at DESC LIMIT 60
            """)
        ]
        for item in logins:
            item["browser"], item["system"] = _device(item.pop("agent"))
            item["where"] = ", ".join(p for p in (item["city"], item["country"]) if p) or "Unknown"

        sign_in_places = [
            {"name": (", ".join(p for p in (r[0], r[1]) if p) or "Unknown"), "count": int(r[2])}
            for r in _rows(conn, """
                SELECT city, country, count(*) FROM sessions
                WHERE created_at > now() - interval '30 days' AND (city <> '' OR country <> '')
                GROUP BY city, country ORDER BY 3 DESC LIMIT 12
            """)
        ]
        # One approximate point per city (the average of its sign-ins' coordinates). IP locations are never exact.
        sign_in_points = [
            {"label": ", ".join(p for p in (r[0], r[1]) if p) or "Unknown", "lat": float(r[2]), "lng": float(r[3]),
             "count": int(r[4])}
            for r in _rows(conn, """
                SELECT city, country, avg(lat), avg(lng), count(*) FROM sessions
                WHERE created_at > now() - interval '30 days' AND lat IS NOT NULL AND lng IS NOT NULL
                GROUP BY city, country ORDER BY 5 DESC LIMIT 200
            """)
        ]

        feed = [
            {"at": _iso(r[0]), "kind": r[1], "username": r[2], "name": r[3]}
            for r in _rows(conn, ACTIVITY_SQL + """
                SELECT x.at, x.kind, a.username, a.name FROM activity x JOIN accounts a ON a.id = x.account_id
                ORDER BY x.at DESC LIMIT 60
            """)
        ]

    return {
        "generated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "totals": totals,
        "series": series,
        "mix_7d": mix,
        "presence": presence_mix,
        "methods": methods,
        "browsers": browsers,
        "systems": systems,
        "places": places,
        "map_points": map_points,
        "users": users,
        "logins": logins,
        "sign_in_places": sign_in_places,
        "sign_in_points": sign_in_points,
        "feed": feed,
    }
