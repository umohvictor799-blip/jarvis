"""Shared Postgres connection (Neon through Vercel). Everything is optional: with no DATABASE_URL the
app runs without accounts and without long-term memory."""

from app.config import DATABASE_URL


def enabled() -> bool:
    return bool(DATABASE_URL)


def connect():
    """Opens a connection and makes sure the tables exist. Use as: `with connect() as conn:`."""
    import psycopg  # imported lazily so the app still starts without the package

    conn = psycopg.connect(DATABASE_URL, connect_timeout=5)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS accounts ("
        " id SERIAL PRIMARY KEY,"
        " username TEXT NOT NULL UNIQUE,"
        " name TEXT NOT NULL,"
        " salt TEXT NOT NULL,"
        " pw_hash TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS sessions ("
        " token_hash TEXT PRIMARY KEY,"
        " account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS memories ("
        " id SERIAL PRIMARY KEY,"
        " account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " fact TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now(),"
        " UNIQUE (account_id, fact))"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS messages ("
        " id SERIAL PRIMARY KEY,"
        " account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " chat_id TEXT NOT NULL,"
        " role TEXT NOT NULL,"
        " content TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    # Profile pictures, friends and direct messages (added later, so kept separate and idempotent).
    conn.execute("ALTER TABLE accounts ADD COLUMN IF NOT EXISTS avatar TEXT")
    conn.execute(
        "CREATE TABLE IF NOT EXISTS friendships ("
        " id SERIAL PRIMARY KEY,"
        " requester_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " addressee_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " status TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now(),"
        " UNIQUE (requester_id, addressee_id))"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS direct_messages ("
        " id SERIAL PRIMARY KEY,"
        " sender_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " recipient_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " content TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    # 'text' for messages, 'added' for the "X added Y" line shown when two people become friends.
    conn.execute("ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'text'")
    return conn
