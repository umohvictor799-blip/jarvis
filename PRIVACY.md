# Jarvisbot privacy notice

This notice describes what Jarvisbot stores and why. It is a plain-language summary of how the
app works. It is not legal advice; have a qualified lawyer review it before it is published to
the public.

## What is stored

- **Account details:** username, display name, a salted password hash (PBKDF2-SHA256), and
  profile picture if you add one. Passwords are never stored in readable form.
- **Sessions:** a random token. Only a SHA-256 hash of it is stored on the server.
- **Messages and media:** chat messages, voice notes, photos and videos you send to Jarvisbot,
  to friends, or in groups.
- **Presence and location:** the time you were last active, and any location you choose to
  share. Shared locations are visible for 12 hours.
- **Sign-in place:** when you sign in, the server records your approximate city and country
  from the network provider's headers. It is not an exact location.
- **Push subscriptions:** the notification endpoint your browser gives us, so messages can reach
  your device when the app is closed.

## What it is used for

Storage is used only to run the app: signing you in, delivering messages, showing presence, and
sending notifications. Messages are sent to third-party AI services (such as Groq and Google
Gemini) to produce replies. Those providers process the text under their own terms.

## Security

- Traffic is served over HTTPS.
- Passwords are hashed with a salted, slow key-derivation function.
- Database access uses parameterised queries.
- Admin access (Jarvis DOM) requires a secret key that is compared in constant time.
- Browsers may call the API only from the app's own origin.
- No system can be guaranteed to be free of vulnerabilities. Report any security issue to the
  contact below rather than testing it on other people's accounts.

## Your choices

You can change your profile details, block other users, and turn off notifications in your
browser or phone settings. To delete your account and the data linked to it, or to ask what is
stored about you, contact the address below. Account deletion is not yet available inside the
app.

## Contact

[Add your contact email here before publishing.]
