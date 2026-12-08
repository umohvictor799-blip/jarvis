# Security

To report a vulnerability, email umohvictor799@gmail.com with the subject "Jarvisbot security". Please include steps to reproduce. Do not test against other people's accounts or data.

Measures in place:

- HTTPS only (HSTS), with a content security policy, `X-Frame-Options: DENY` and `nosniff`.
- CORS limited to the app's own origin (set `ALLOWED_ORIGINS` to change it).
- Passwords hashed with PBKDF2-SHA256 (200,000 iterations); session tokens stored as SHA-256 hashes; constant-time comparisons.
- Sign-in, sign-up, Google sign-in and reset requests are rate limited per IP address, and failed sign-ins are limited per account (`app/guard.py`).
- Reset codes are stored only as salted hashes, expire after 10 minutes and lock after five wrong tries.
- Sessions stay signed in on a device until the person signs out, deletes the account, or resets the password (which ends every session).
- Secrets (API keys, database URL, Gmail app password, DOM_KEY) are read from environment variables and never committed.
