# 0009. The page: a token, a signed cookie and an Origin check

> **TL;DR:** The approval page asks for a token, keeps the session in a signed, HTTP-only,
> `SameSite=Lax` cookie, and refuses any form whose `Origin` is not its own. Its referrer policy
> is `same-origin`, not `no-referrer`.

Accepted · November 2026

## Context

The page decides what gets created in Linear, so it must not be usable by someone else, nor by
another site through the owner's browser. The session must also survive Google's redirect back
after connecting Gmail, which is a navigation from another site.

## Decision

- Sign-in compares the submitted token with `MAILROOM_UI_TOKEN` in constant time.
- The session is a value signed with `MAILROOM_SECRET`, in an HTTP-only cookie for 30 days,
  marked `Secure` when `PUBLIC_URL` is HTTPS.
  `SameSite=Lax` keeps it on Google's redirect back; `Strict` would drop it there.
- Every POST must carry an `Origin` equal to `PUBLIC_URL`'s.
- The page sets its referrer policy to `same-origin` with a meta tag. A browser smoke test found
  that `no-referrer` makes browsers send `Origin: null` with the page's own forms, so every
  approval was refused.
- The OAuth flow keeps its state and PKCE verifier in a signed cookie scoped to the callback,
  for 10 minutes.

## Alternatives considered

- **CSRF tokens in every form.** Works, but the Origin check covers the same attack with less
  state, and every supported browser sends `Origin` on POST.
- **Accounts with passwords.** One owner, one token; several people would need accounts and a
  say in who approves what ([roadmap](../roadmap.md)).

## Consequences

- The page has to be opened at exactly `PUBLIC_URL`: at `localhost` instead of `127.0.0.1`, the
  Origin check refuses its forms.
- Without TLS in front, the cookie and token travel in clear, so the Docker setup binds the port
  to `127.0.0.1` only.
