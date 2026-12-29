import hashlib
import inspect
"""Shared Postgres connection (Neon through Vercel). Everything is optional: with no DATABASE_URL the
app runs without accounts and without long-term memory."""

from app.config import DATABASE_URL


def enabled() -> bool:
    return bool(DATABASE_URL)


_schema_ready = False  # the table setup runs once per server process, not on every request


_pool = None
_pool_failed = False


def _get_pool():
    """A small connection pool: reusing open connections makes each request much faster on Neon.
    If the pool package is missing, every request opens its own connection, as before."""
    global _pool, _pool_failed
    if _pool is None and not _pool_failed:
        try:
            from psycopg_pool import ConnectionPool

            _pool = ConnectionPool(
                DATABASE_URL,
                min_size=1,
                max_size=3,
                max_idle=60,
                timeout=8,
                kwargs={"connect_timeout": 5},
                check=ConnectionPool.check_connection,
                open=True,
            )
        except Exception:
            _pool_failed = True
    return _pool


def connect():
    """Gives a connection that commits on success. Use as: `with connect() as conn:`."""
    import psycopg  # imported lazily so the app still starts without the package

    global _schema_ready
    if not _schema_ready:
        # A new server instance used to re-run all the table statements (one round trip each) before its first
        # request. Now it checks a stored fingerprint of the setup code and runs the statements only when it changed.
        conn = psycopg.connect(DATABASE_URL, connect_timeout=5)
        try:
            conn.execute("CREATE TABLE IF NOT EXISTS schema_meta (key text PRIMARY KEY, value text NOT NULL)")
            row = conn.execute("SELECT value FROM schema_meta WHERE key = 'schema'").fetchone()
            if not row or row[0] != SCHEMA_VERSION:
                _create_tables(conn)
                conn.execute(
                    "INSERT INTO schema_meta (key, value) VALUES ('schema', %s) "
                    "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                    (SCHEMA_VERSION,),
                )
            conn.commit()
        finally:
            conn.close()
        _schema_ready = True
    pool = _get_pool()
    if pool is not None:
        return pool.connection()
    return psycopg.connect(DATABASE_URL, connect_timeout=5)


def _create_tables(conn) -> None:
    # Several server instances can start at once. Only one may run this setup at a time: the ALTER TABLE
    # statements take exclusive locks, and two instances taking them in different orders deadlock.
    # The lock is released when the setup transaction commits.
    conn.execute("SELECT pg_advisory_xact_lock(424242)")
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
    # One live password-reset code per account. Only a salted hash of the code is stored.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS password_resets ("
        " account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,"
        " salt TEXT NOT NULL,"
        " code_hash TEXT NOT NULL,"
        " expires_at TIMESTAMPTZ NOT NULL,"
        " tries INTEGER NOT NULL DEFAULT 0,"
        " sent_at TIMESTAMPTZ NOT NULL DEFAULT now())"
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
    conn.execute("ALTER TABLE accounts ADD COLUMN IF NOT EXISTS cover TEXT")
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
    conn.execute("ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ")
    conn.execute(
        "CREATE TABLE IF NOT EXISTS contact_names ("
        " owner_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " friend_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " nickname TEXT NOT NULL,"
        " PRIMARY KEY (owner_id, friend_id))"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS statuses ("
        " id SERIAL PRIMARY KEY,"
        " account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " kind TEXT NOT NULL,"
        " content TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS status_views ("
        " status_id INTEGER NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,"
        " viewer_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " viewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),"
        " PRIMARY KEY (status_id, viewer_id))"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS push_subscriptions ("
        " id SERIAL PRIMARY KEY,"
        " account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " endpoint TEXT UNIQUE NOT NULL,"
        " p256dh TEXT NOT NULL,"
        " auth TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS groups ("
        " id SERIAL PRIMARY KEY,"
        " name TEXT NOT NULL,"
        " created_by INTEGER REFERENCES accounts(id) ON DELETE SET NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS group_members ("
        " group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,"
        " account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " role TEXT NOT NULL DEFAULT 'member',"
        " joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),"
        " PRIMARY KEY (group_id, account_id))"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS group_messages ("
        " id SERIAL PRIMARY KEY,"
        " group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,"
        " sender_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,"
        " content TEXT NOT NULL,"
        " kind TEXT NOT NULL DEFAULT 'text',"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    # Media (photos and videos sent in chats and statuses), uploaded in parts and kept as base64.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS media ("
        " token TEXT PRIMARY KEY,"
        " account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " mime TEXT NOT NULL,"
        " data TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS media_parts ("
        " token TEXT NOT NULL,"
        " idx INTEGER NOT NULL,"
        " account_id INTEGER NOT NULL,"
        " mime TEXT NOT NULL,"
        " data TEXT NOT NULL,"
        " PRIMARY KEY (token, idx))"
    )
    # Likes and comments on statuses.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS status_likes ("
        " status_id INTEGER NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,"
        " account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now(),"
        " PRIMARY KEY (status_id, account_id))"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS status_comments ("
        " id SERIAL PRIMARY KEY,"
        " status_id INTEGER NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,"
        " account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " content TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    # Emoji reactions on direct and group messages. scope is 'dm' or 'group'.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS message_reactions ("
        " scope TEXT NOT NULL,"
        " message_id INTEGER NOT NULL,"
        " account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " emoji TEXT NOT NULL,"
        " PRIMARY KEY (scope, message_id, account_id, emoji))"
    )
    # Presence (last time the app was open) and shared locations.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS presence ("
        " account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,"
        " last_seen TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS locations ("
        " account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,"
        " lat DOUBLE PRECISION NOT NULL,"
        " lng DOUBLE PRECISION NOT NULL,"
        " label TEXT NOT NULL DEFAULT '',"
        " shared BOOLEAN NOT NULL DEFAULT true,"
        " updated_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    # Who is typing in which chat right now (rows older than a few seconds are ignored).
    conn.execute(
        "CREATE TABLE IF NOT EXISTS typing ("
        " chat_key TEXT NOT NULL,"
        " account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),"
        " PRIMARY KEY (chat_key, account_id))"
    )
    # Replies: a snapshot of who and what was quoted, so the quote stays readable.
    for table in ("direct_messages", "group_messages"):
        conn.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS reply_name TEXT")
        conn.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS reply_text TEXT")
        # Edits and deletes for everyone: a deleted message keeps its row and shows as "deleted".
        conn.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ")
        conn.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ")
    # A status comment also lands in the chat as a message that points at the status (shown with its photo or video).
    conn.execute("ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS status_id INTEGER")
    # Blocks: a blocked person cannot message the blocker, and the blocker cannot message them.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS user_blocks ("
        " blocker_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " blocked_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now(),"
        " PRIMARY KEY (blocker_id, blocked_id))"
    )
    # Reports: someone flags a person (and optionally one message) for review. Kept for the admin to read.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS reports ("
        " id SERIAL PRIMARY KEY,"
        " reporter_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " reported_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " message_id INTEGER,"
        " scope TEXT,"
        " reason TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS calls ("
        " id SERIAL PRIMARY KEY,"
        " caller_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " callee_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " video BOOLEAN NOT NULL DEFAULT FALSE,"
        " status TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now(),"
        " answered_at TIMESTAMPTZ,"
        " ended_at TIMESTAMPTZ,"
        " touched_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS call_signals ("
        " id BIGSERIAL PRIMARY KEY,"
        " call_id INTEGER NOT NULL REFERENCES calls(id) ON DELETE CASCADE,"
        " to_account INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " kind TEXT NOT NULL,"
        " payload TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS group_calls ("
        " id SERIAL PRIMARY KEY,"
        " group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,"
        " video BOOLEAN NOT NULL DEFAULT FALSE,"
        " created_by INTEGER REFERENCES accounts(id) ON DELETE SET NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now(),"
        " ended_at TIMESTAMPTZ)"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS group_call_members ("
        " call_id INTEGER NOT NULL REFERENCES group_calls(id) ON DELETE CASCADE,"
        " account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),"
        " seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),"
        " PRIMARY KEY (call_id, account_id))"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS group_call_signals ("
        " id BIGSERIAL PRIMARY KEY,"
        " call_id INTEGER NOT NULL REFERENCES group_calls(id) ON DELETE CASCADE,"
        " from_account INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " to_account INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,"
        " kind TEXT NOT NULL,"
        " payload TEXT NOT NULL,"
        " created_at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    conn.execute("ALTER TABLE accounts ADD COLUMN IF NOT EXISTS last_seen_visible BOOLEAN NOT NULL DEFAULT TRUE")
    conn.execute("ALTER TABLE accounts ADD COLUMN IF NOT EXISTS disappear_seconds INTEGER NOT NULL DEFAULT 0")
    conn.execute("ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ")
    conn.execute("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS ip TEXT")
    conn.execute("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS user_agent TEXT")
    conn.execute("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS via TEXT")
    conn.execute("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS city TEXT")
    conn.execute("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS region TEXT")
    conn.execute("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS country TEXT")
    conn.execute("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION")
    conn.execute("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION")
    # Counters for sign-in and reset attempts (see app/guard.py). Rows older than two days are removed.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS auth_attempts ("
        " id BIGSERIAL PRIMARY KEY,"
        " bucket TEXT NOT NULL,"
        " at TIMESTAMPTZ NOT NULL DEFAULT now())"
    )
    conn.execute("CREATE INDEX IF NOT EXISTS auth_attempts_bucket_at ON auth_attempts (bucket, at)")


# A fingerprint of the table setup code: when it changes, the setup runs once more on the next start.
try:
    SCHEMA_VERSION = hashlib.sha256(inspect.getsource(_create_tables).encode()).hexdigest()[:16]
except (OSError, TypeError):  # no source available: run the setup on each start, as before
    SCHEMA_VERSION = "always"
