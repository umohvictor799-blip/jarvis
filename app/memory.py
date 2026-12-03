"""Long-term memory: durable facts about each signed-in user, kept in Postgres (Neon through Vercel).

Everything here is optional. With no DATABASE_URL, memory is off and replies work as before.
"""

from app import db

MAX_FACTS = 200  # per account


def enabled() -> bool:
    return db.enabled()


def list_facts(account_id: int) -> list[dict]:
    """Returns [{"id": int, "fact": str}], oldest first."""
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT id, fact FROM memories WHERE account_id = %s ORDER BY id LIMIT %s",
            (account_id, MAX_FACTS),
        ).fetchall()
    return [{"id": row[0], "fact": row[1]} for row in rows]


def save_facts(account_id: int, facts: list[str]) -> None:
    if not facts:
        return
    with db.connect() as conn:
        for fact in facts:
            conn.execute(
                "INSERT INTO memories (account_id, fact) VALUES (%s, %s) ON CONFLICT (account_id, fact) DO NOTHING",
                (account_id, fact),
            )


def delete_fact(account_id: int, fact_id: int) -> None:
    with db.connect() as conn:
        conn.execute("DELETE FROM memories WHERE account_id = %s AND id = %s", (account_id, fact_id))


def clear_facts(account_id: int) -> None:
    with db.connect() as conn:
        conn.execute("DELETE FROM memories WHERE account_id = %s", (account_id,))
