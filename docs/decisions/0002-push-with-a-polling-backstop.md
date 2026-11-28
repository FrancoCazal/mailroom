# 0002. Push for speed, polling as a backstop

> **TL;DR:** In push mode Gmail notifies through Pub/Sub, and mailroom still syncs every 15
> minutes, because Pub/Sub can deliver a notification late, twice or not at all. Either way a
> sync reads Gmail's history since the last ID kept.

Accepted · November 2026

## Context

Gmail can publish a notification to a Pub/Sub topic when a mailbox changes. The notification
carries no mail, only the mailbox and a history ID. Pub/Sub delivers at least once, with no
promise about delay. A `watch` lasts 7 days, and Google advises renewing it daily. Gmail also
keeps history for a limited time: asking for history that is too old returns HTTP 404.

## Decision

- Two modes. `GMAIL_MODE=poll` queues a sync every `GMAIL_POLL_SECONDS`. `GMAIL_MODE=push`
  calls `watch`, renews it daily as a job, takes notifications at `/webhooks/gmail`, and still
  queues a sync every 15 minutes.
- A notification only queues a sync. The sync reads history since the last ID kept, so a
  late, repeated or missing notification changes nothing: the next sync reads the same history.
- Syncs for a mailbox share a queue key, so a burst of notifications becomes one sync.
- On a 404 for history, the sync reads `in:inbox newer_than:2d` and skips the IDs it already has.

## Alternatives considered

- **Polling only.** Simpler and needs no public address, but each check is a request whether
  or not mail arrived, and a minute is the shortest sensible delay. It stays as a mode.
- **Push only.** Faster, but a dropped notification would leave an email unread until the next
  one arrives.
- **Reading the message named in the notification.** Notifications name no message, and
  trusting them as the source of truth would make a lost one a lost email.

## Consequences

- Push needs a public HTTPS address and a Pub/Sub setup; poll mode needs neither.
- The worst case under push is an email read 15 minutes late, not one never read.
- The push endpoint is public, so it checks a Google-signed token for its audience and service
  account before queueing anything.
- Push has run only against stand-ins so far: see the [roadmap](../roadmap.md).
