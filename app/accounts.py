"""Accounts: sign up, sign in, and sessions. Passwords are never stored, only salted PBKDF2 hashes.

A session token is random. The server keeps only its SHA-256 hash, and the phone keeps the token
so the user stays signed in on that device.
"""

import hashlib
import hmac
import json
import re
import secrets
import urllib.parse
import urllib.request

from app import db

USERNAME_PATTERN = re.compile(r"^[a-zA-Z0-9_.]{3,24}$")
ITERATIONS = 200_000


class AccountError(ValueError):
    """A problem the user can fix: taken username, wrong password, and so on."""


def _hash_password(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), ITERATIONS).hex()


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _new_session(conn, account_id: int) -> str:
    token = secrets.token_urlsafe(32)
    conn.execute(
        "INSERT INTO sessions (token_hash, account_id) VALUES (%s, %s)", (_token_hash(token), account_id)
    )
    return token


def _public(account_id: int, username: str, name: str) -> dict:
    return {"id": account_id, "username": username, "name": name}


def sign_up(username: str, password: str, name: str) -> tuple[dict, str]:
    username = username.strip().lower()
    if not USERNAME_PATTERN.match(username):
        raise AccountError("Usernames use 3 to 24 letters, numbers, dots or underscores.")
    if len(password) < 6:
        raise AccountError("Your password needs at least 6 characters.")
    display = name.strip() or username
    salt = secrets.token_hex(16)
    with db.connect() as conn:
        taken = conn.execute("SELECT 1 FROM accounts WHERE username = %s", (username,)).fetchone()
        if taken:
            raise AccountError("That username is already taken. Try signing in instead.")
        row = conn.execute(
            "INSERT INTO accounts (username, name, salt, pw_hash) VALUES (%s, %s, %s, %s) RETURNING id",
            (username, display, salt, _hash_password(password, salt)),
        ).fetchone()
        token = _new_session(conn, row[0])
    return _public(row[0], username, display), token


def sign_in(username: str, password: str) -> tuple[dict, str]:
    username = username.strip().lower()
    with db.connect() as conn:
        row = conn.execute(
            "SELECT id, name, salt, pw_hash FROM accounts WHERE username = %s", (username,)
        ).fetchone()
        # Compare even when the account is missing, so timing does not reveal which usernames exist.
        salt = row[2] if row else secrets.token_hex(16)
        candidate = _hash_password(password, salt)
        if not row or not hmac.compare_digest(candidate, row[3]):
            raise AccountError("That username and password do not match.")
        token = _new_session(conn, row[0])
    return _public(row[0], username, row[1]), token


def for_token(token: str) -> dict | None:
    """The account a session token belongs to, or None when the token is unknown."""
    with db.connect() as conn:
        row = conn.execute(
            "SELECT a.id, a.username, a.name FROM sessions s JOIN accounts a ON a.id = s.account_id "
            "WHERE s.token_hash = %s",
            (_token_hash(token),),
        ).fetchone()
    return _public(row[0], row[1], row[2]) if row else None


def sign_out(token: str) -> None:
    with db.connect() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = %s", (_token_hash(token),))


GOOGLE_ISSUERS = ("accounts.google.com", "https://accounts.google.com")


def sign_in_google(credential: str, client_id: str) -> tuple[dict, str]:
    """Checks a Google ID token with Google, then signs in (or creates) the matching account."""
    if not client_id:
        raise AccountError("Google sign-in is not set up yet.")
    url = "https://oauth2.googleapis.com/tokeninfo?id_token=" + urllib.parse.quote(credential)
    try:
        with urllib.request.urlopen(url, timeout=10) as response:
            info = json.loads(response.read())
    except Exception as exc:
        raise AccountError("Google sign-in could not be checked. Try again.") from exc
    if info.get("aud") != client_id or info.get("iss") not in GOOGLE_ISSUERS:
        raise AccountError("That Google sign-in is not for Jarvisbot.")
    if info.get("email_verified") not in (True, "true"):
        raise AccountError("Verify your Google email first.")

    username = f"g_{info['sub']}"[:24]
    name = (info.get("given_name") or info.get("name") or "Friend").strip()[:40]
    with db.connect() as conn:
        row = conn.execute("SELECT id, name FROM accounts WHERE username = %s", (username,)).fetchone()
        if row:
            account_id, name = row[0], row[1]  # keep the name already saved for this account
        else:
            salt = secrets.token_hex(16)
            # Google accounts have no password; a random one keeps the table simple and unusable.
            row = conn.execute(
                "INSERT INTO accounts (username, name, salt, pw_hash) VALUES (%s, %s, %s, %s) RETURNING id",
                (username, name, salt, _hash_password(secrets.token_urlsafe(32), salt)),
            ).fetchone()
            account_id = row[0]
        token = _new_session(conn, account_id)
    return _public(account_id, username, name), token
