"""Chat history kept per account in Postgres, so Jarvisbot can remember conversations on any device.

Only signed-in accounts have history. Guests keep their chats on the device alone.
"""

from app import db

MAX_CHARS = 1500  # per message, to keep the database and the prompt small


def save_turn(account_id: int, chat_id: str, user_text: str, reply: str) -> None:
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO messages (account_id, chat_id, role, content) VALUES "
            "(%s, %s, 'user', %s), (%s, %s, 'assistant', %s)",
            (account_id, chat_id, user_text[:MAX_CHARS], account_id, chat_id, reply[:MAX_CHARS]),
        )


def recent_elsewhere(account_id: int, chat_id: str, limit: int = 30) -> list[tuple[str, str]]:
    """The latest messages from this account's other chats, oldest first."""
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT role, content FROM messages WHERE account_id = %s AND chat_id <> %s "
            "ORDER BY id DESC LIMIT %s",
            (account_id, chat_id, limit),
        ).fetchall()
    return [(row[0], row[1]) for row in reversed(rows)]


def clear(account_id: int) -> None:
    with db.connect() as conn:
        conn.execute("DELETE FROM messages WHERE account_id = %s", (account_id,))
