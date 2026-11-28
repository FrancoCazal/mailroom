# 0001. Read Gmail with the read-only scope

> **TL;DR:** mailroom asks Google for `gmail.readonly` and nothing else. It never sends, labels
> or deletes mail, and keeps what it knows about each email in its own tables.

Accepted · November 2026

## Context

mailroom needs to read new mail. Google sorts Gmail scopes by risk: reading mail is a
restricted scope, and so is changing it. A wider scope would let mailroom label what it filed
("filed", "not a task") inside Gmail, which a person would see in their inbox.

## Decision

Request `https://www.googleapis.com/auth/gmail.readonly` only. The OAuth callback checks the
granted scopes and refuses a grant without it, since Google's consent screen lets a person
untick Gmail. What mailroom decided about each email lives in `mailroom_messages`.

## Alternatives considered

- **`gmail.modify`**, to label filed mail in Gmail. Restricted too, and it lets the app change
  every message in the inbox. Labels are a convenience; the page already shows each outcome.
- **`gmail.metadata`**, headers only. Not enough: the model needs the body to decide.

## Consequences

- A leaked refresh token can read the inbox but not change it. It is stored encrypted
  ([architecture](../architecture.md#security)).
- The inbox does not show what mailroom did with each email; the page does.
- Reading mail is still restricted: an app open to the public would need Google's verification
  and a security assessment. See [0008](0008-personal-audience.md).
