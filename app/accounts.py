"""Accounts: sign up, sign in, and sessions. Passwords are never stored, only salted PBKDF2 hashes.

A session token is random. The server keeps only its SHA-256 hash, and the phone keeps the token
so the user stays signed in on that device.
"""

import hashlib
import hmac
import json
import os
import re
import secrets
import smtplib
import ssl
import urllib.parse
import urllib.request
from email.message import EmailMessage

from app import db

USERNAME_PATTERN = re.compile(r"^[a-zA-Z0-9_.@+-]{3,60}$")
EMAIL_PATTERN = re.compile(r"^[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*\.[a-z]{2,24}$")
ITERATIONS = 200_000
MIN_PASSWORD = 8
RESET_MINUTES = 10  # how long a code works
RESET_MAX_TRIES = 5  # wrong guesses before the code is thrown away
RESET_WAIT_SECONDS = 60  # gap before another code can be sent to the same address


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
        raise AccountError("Usernames use 3 to 60 letters, numbers, dots, underscores or an email address.")
    if not password:
        raise AccountError("Enter a password.")
    if len(password) < MIN_PASSWORD:
        raise AccountError(f"Use at least {MIN_PASSWORD} characters for the password.")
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


SESSION_DAYS = 90  # a session stops working this many days after it was made; sign in again after that


def for_token(token: str) -> dict | None:
    """The account a session token belongs to, or None when the token is unknown or has expired."""
    with db.connect() as conn:
        row = conn.execute(
            "SELECT a.id, a.username, a.name FROM sessions s JOIN accounts a ON a.id = s.account_id "
            "WHERE s.token_hash = %s AND s.created_at > now() - make_interval(days => %s)",
            (_token_hash(token), SESSION_DAYS),
        ).fetchone()
    return _public(row[0], row[1], row[2]) if row else None


def sign_out(token: str) -> None:
    with db.connect() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = %s", (_token_hash(token),))


def delete_account(account_id: int) -> None:
    """Removes the account and everything it owns: sessions, chats, statuses, photos and voice notes,
    locations, push subscriptions and friendships. Direct messages with friends are removed for both
    people. Messages the account posted in shared groups stay, without its name (see the privacy notice)."""
    with db.connect() as conn:
        conn.execute(
            "DELETE FROM media_parts WHERE token IN (SELECT token FROM media WHERE account_id = %s)",
            (account_id,),
        )
        conn.execute("DELETE FROM accounts WHERE id = %s", (account_id,))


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


# ---------- Forgotten password: a 6-digit code emailed to the account's Gmail address ----------


def email_ready() -> bool:
    """True when the server has the Gmail sender set up (GMAIL_USER and a GMAIL_APP_PASSWORD)."""
    return bool(os.environ.get("GMAIL_USER", "").strip() and os.environ.get("GMAIL_APP_PASSWORD", "").strip())


def _code_hash(code: str, salt: str) -> str:
    # The same slow PBKDF2 as passwords, so a stolen table cannot be brute-forced in a moment.
    return _hash_password(code, salt)


def _send_code(to_address: str, code: str) -> None:
    sender = os.environ["GMAIL_USER"].strip()
    app_password = os.environ["GMAIL_APP_PASSWORD"].replace(" ", "").strip()
    message = EmailMessage()
    message["Subject"] = f"{code} is your Jarvisbot code"
    message["From"] = f"Jarvisbot <{sender}>"
    message["To"] = to_address
    message.set_content(
        f"Your Jarvisbot reset code is {code}.\n\n"
        f"It works for {RESET_MINUTES} minutes. If you did not ask to reset your password, ignore this email. "
        "Your account stays as it is.\n"
    )
    with smtplib.SMTP("smtp.gmail.com", 587, timeout=15) as smtp:
        smtp.starttls(context=ssl.create_default_context())
        smtp.login(sender, app_password)
        smtp.send_message(message)


def request_reset(address: str) -> None:
    """Emails a new code if an account uses this address. Gives the same answer either way."""
    address = address.strip().lower()
    if not EMAIL_PATTERN.match(address):
        raise AccountError("Enter the Gmail address your account was made with.")
    if not email_ready():
        raise AccountError("Password reset email is not set up yet. The owner needs to add the Gmail sender.")
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM accounts WHERE username = %s", (address,)).fetchone()
        if not row:
            return  # nothing is sent, and the reply is the same, so no one can learn which emails have accounts
        account_id = row[0]
        recent = conn.execute(
            "SELECT 1 FROM password_resets WHERE account_id = %s AND sent_at > now() - make_interval(secs => %s)",
            (account_id, RESET_WAIT_SECONDS),
        ).fetchone()
        if recent:
            return  # a code was sent a moment ago; wait before asking for another
        code = f"{secrets.randbelow(1_000_000):06d}"
        salt = secrets.token_hex(16)
        conn.execute(
            "INSERT INTO password_resets (account_id, salt, code_hash, expires_at, tries, sent_at) "
            "VALUES (%s, %s, %s, now() + make_interval(mins => %s), 0, now()) "
            "ON CONFLICT (account_id) DO UPDATE SET salt = EXCLUDED.salt, code_hash = EXCLUDED.code_hash, "
            "expires_at = EXCLUDED.expires_at, tries = 0, sent_at = EXCLUDED.sent_at",
            (account_id, salt, _code_hash(code, salt), RESET_MINUTES),
        )
    try:
        _send_code(address, code)
    except Exception as exc:
        # Do not leave a code behind that nobody received.
        with db.connect() as conn:
            conn.execute("DELETE FROM password_resets WHERE account_id = %s", (account_id,))
        raise AccountError("The code could not be emailed. Try again in a minute.") from exc


def confirm_reset(address: str, code: str, new_password: str) -> tuple[dict, str]:
    """Checks the emailed code, sets the new password, signs out every old session and signs in."""
    address = address.strip().lower()
    code = code.strip()
    if not re.fullmatch(r"\d{6}", code):
        raise AccountError("The code is 6 digits.")
    if len(new_password) < MIN_PASSWORD:
        raise AccountError(f"Use at least {MIN_PASSWORD} characters for the new password.")
    # The outcome is decided inside the block and raised after it, because a raised error rolls back
    # the block, and the wrong-guess count has to be saved.
    outcome = "missing"
    with db.connect() as conn:
        row = conn.execute(
            "SELECT a.id, a.name, r.salt, r.code_hash, r.tries, r.expires_at > now() "
            "FROM accounts a JOIN password_resets r ON r.account_id = a.id WHERE a.username = %s",
            (address,),
        ).fetchone()
        if row:
            account_id, name, salt, code_hash, tries, unexpired = row
            if not unexpired or tries >= RESET_MAX_TRIES:
                conn.execute("DELETE FROM password_resets WHERE account_id = %s", (account_id,))
                outcome = "expired"
            else:
                conn.execute("UPDATE password_resets SET tries = tries + 1 WHERE account_id = %s", (account_id,))
                if not hmac.compare_digest(_code_hash(code, salt), code_hash):
                    outcome = "wrong"
                else:
                    new_salt = secrets.token_hex(16)
                    conn.execute(
                        "UPDATE accounts SET salt = %s, pw_hash = %s WHERE id = %s",
                        (new_salt, _hash_password(new_password, new_salt), account_id),
                    )
                    conn.execute("DELETE FROM password_resets WHERE account_id = %s", (account_id,))
                    conn.execute("DELETE FROM sessions WHERE account_id = %s", (account_id,))
                    token = _new_session(conn, account_id)
                    outcome = "ok"
    if outcome == "ok":
        return _public(account_id, address, name), token
    if outcome == "wrong":
        raise AccountError("That code is not right.")
    if outcome == "expired":
        raise AccountError("That code has run out. Ask for a new one.")
    raise AccountError("That code is not right or has run out. Ask for a new one.")
