"""Who is online right now, and where people have chosen to share their location."""

from app import db

def ping(account_id: int) -> None:
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO presence (account_id, last_seen) VALUES (%s, now()) "
            "ON CONFLICT (account_id) DO UPDATE SET last_seen = now()",
            (account_id,),
        )


def attach(conn, cards: list[dict]) -> None:
    """Adds online and location to each person card, in place."""
    if not cards:
        return
    ids = [card["id"] for card in cards]
    online = {row[0] for row in conn.execute(
        "SELECT account_id FROM presence WHERE account_id = ANY(%s) AND last_seen > now() - interval '2 minutes'",
        (ids,),
    ).fetchall()}
    places = {row[0]: row for row in conn.execute(
        "SELECT account_id, lat, lng, label, updated_at FROM locations "
        "WHERE account_id = ANY(%s) AND shared AND updated_at > now() - interval '12 hours'",
        (ids,),
    ).fetchall()}
    seen = {row[0]: row[1] for row in conn.execute(
        "SELECT p.account_id, p.last_seen FROM presence p JOIN accounts a ON a.id = p.account_id "
        "WHERE p.account_id = ANY(%s) AND a.last_seen_visible",
        (ids,),
    ).fetchall()}
    for card in cards:
        card["online"] = card["id"] in online
        card["last_seen"] = seen[card["id"]].isoformat() if card["id"] in seen else None
        place = places.get(card["id"])
        card["location"] = _place(place) if place else None


def _place(row) -> dict:
    return {"lat": row[1], "lng": row[2], "label": row[3], "at": row[4].isoformat()}


def set_location(account_id: int, lat: float, lng: float, label: str) -> None:
    from app.social import SocialError
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        raise SocialError("That location is not valid.")
    clean = label.strip()[:120]
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO locations (account_id, lat, lng, label, shared, updated_at) "
            "VALUES (%s, %s, %s, %s, true, now()) ON CONFLICT (account_id) DO UPDATE SET "
            "lat = EXCLUDED.lat, lng = EXCLUDED.lng, label = EXCLUDED.label, shared = true, updated_at = now()",
            (account_id, lat, lng, clean),
        )


def stop_sharing(account_id: int) -> None:
    with db.connect() as conn:
        conn.execute("UPDATE locations SET shared = false WHERE account_id = %s", (account_id,))


def map_people(account_id: int) -> dict:
    """You and your friends, with the ones who share a location and whether they are online."""
    with db.connect() as conn:
        friend_rows = conn.execute(
            "SELECT a.id, a.username, a.name, a.avatar FROM friendships f JOIN accounts a "
            "ON a.id = CASE WHEN f.requester_id = %s THEN f.addressee_id ELSE f.requester_id END "
            "WHERE f.status = 'accepted' AND (f.requester_id = %s OR f.addressee_id = %s)",
            (account_id, account_id, account_id),
        ).fetchall()
        me = conn.execute("SELECT id, username, name, avatar FROM accounts WHERE id = %s", (account_id,)).fetchone()
        cards = [{"id": r[0], "username": r[1], "name": r[2], "avatar": r[3]} for r in friend_rows]
        cards.append({"id": me[0], "username": me[1], "name": me[2], "avatar": me[3], "me": True})
        attach(conn, cards)
    return {"people": [c for c in cards if c.get("location")]}


DISAPPEAR_CHOICES = (0, 86400, 604800, 7776000)


def get_privacy(account_id: int) -> dict:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT last_seen_visible, disappear_seconds FROM accounts WHERE id = %s", (account_id,)
        ).fetchone()
    return {"last_seen_visible": bool(row[0]), "disappear_seconds": int(row[1])}


def set_privacy(account_id: int, last_seen_visible: bool | None, disappear_seconds: int | None) -> dict:
    from app.social import SocialError
    if disappear_seconds is not None and disappear_seconds not in DISAPPEAR_CHOICES:
        raise SocialError("Choose Off, 24 hours, 7 days or 90 days.")
    with db.connect() as conn:
        if last_seen_visible is not None:
            conn.execute("UPDATE accounts SET last_seen_visible = %s WHERE id = %s", (last_seen_visible, account_id))
        if disappear_seconds is not None:
            conn.execute("UPDATE accounts SET disappear_seconds = %s WHERE id = %s", (disappear_seconds, account_id))
    return get_privacy(account_id)
