"""Long-term memory: durable facts about the user, kept in Postgres (Neon through Vercel).

Everything here is optional. When DATABASE_URL is not set, memory is simply off and
Jarvisbot behaves as before.
"""

from app.config import DATABASE_URL

MAX_FACTS = 200  # oldest facts are kept; new ones are added until this limit


def enabled() -> bool:
    return bool(DATABASE_URL)


def _connect():
    import psycopg  # imported lazily so the app still starts without the package

    conn = psycopg.connect(DATABASE_URL, connect_timeout=5)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS memories ("
        " id SERIAL PRIMARY KEY,"
        " fact TEXT NOT NULL UNIQUE,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    return conn


def list_facts() -> list[dict]:
    """Returns [{"id": int, "fact": str}], oldest first."""
    if not enabled():
        return []
    with _connect() as conn:
        rows = conn.execute("SELECT id, fact FROM memories ORDER BY id LIMIT %s", (MAX_FACTS,)).fetchall()
    return [{"id": row[0], "fact": row[1]} for row in rows]


def save_facts(facts: list[str]) -> None:
    if not enabled() or not facts:
        return
    with _connect() as conn:
        for fact in facts:
            conn.execute("INSERT INTO memories (fact) VALUES (%s) ON CONFLICT (fact) DO NOTHING", (fact,))


def delete_fact(fact_id: int) -> None:
    if not enabled():
        return
    with _connect() as conn:
        conn.execute("DELETE FROM memories WHERE id = %s", (fact_id,))


def clear_facts() -> None:
    if not enabled():
        return
    with _connect() as conn:
        conn.execute("DELETE FROM memories")
