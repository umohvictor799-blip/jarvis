"""Web push: sends a notification to a person's phone, even when the app is closed.

Needs the VAPID keys in the environment. If they or the library are missing, nothing is sent
and messages still work, so push can never stop the app from working."""
import json
import os

from app import db


def save_subscription(account_id: int, endpoint: str, p256dh: str, auth: str) -> None:
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO push_subscriptions (account_id, endpoint, p256dh, auth) VALUES (%s, %s, %s, %s) "
            "ON CONFLICT (endpoint) DO UPDATE SET account_id = EXCLUDED.account_id, "
            "p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth",
            (account_id, endpoint, p256dh, auth),
        )


def remove_subscription(account_id: int, endpoint: str) -> None:
    with db.connect() as conn:
        conn.execute("DELETE FROM push_subscriptions WHERE account_id = %s AND endpoint = %s", (account_id, endpoint))


def notify(account_id: int, title: str, body: str, url: str = "/", tag: str = "jarvisbot") -> None:
    """Sends to every device this account has turned notifications on for. Never raises."""
    try:
        private_key = os.environ.get("VAPID_PRIVATE_KEY")
        if not private_key or not os.environ.get("VAPID_PUBLIC_KEY"):
            return
        from pywebpush import WebPushException, webpush  # imported here so a missing library cannot break the app

        with db.connect() as conn:
            subs = conn.execute(
                "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE account_id = %s", (account_id,)
            ).fetchall()
        payload = json.dumps({"title": title[:60], "body": body[:140], "url": url, "tag": tag})
        for sub_id, endpoint, p256dh, auth in subs:
            try:
                webpush(
                    subscription_info={"endpoint": endpoint, "keys": {"p256dh": p256dh, "auth": auth}},
                    data=payload,
                    vapid_private_key=private_key,
                    vapid_claims={"sub": os.environ.get("VAPID_SUBJECT", "https://jarvisbot.vercel.app")},
                    ttl=86400,
                    timeout=4,  # a slow push service must never hold up a message
                )
            except WebPushException as exc:
                status = getattr(getattr(exc, "response", None), "status_code", None)
                if status in (404, 410):  # the phone unsubscribed: forget this device
                    with db.connect() as conn:
                        conn.execute("DELETE FROM push_subscriptions WHERE id = %s", (sub_id,))
    except Exception:
        return
