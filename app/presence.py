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
    for card in cards:
        card["online"] = card["id"] in online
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
