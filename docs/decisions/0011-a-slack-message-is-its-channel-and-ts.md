# 0011. A Slack message is its channel and ts

> **TL;DR:** A Slack message's row is keyed by workspace, channel and `ts`, which every delivery
> of it shares. The socket acknowledges an event only after that row exists, so a lost event is
> resent and a resent one is read once.

Accepted · November 2026

## Context

Slack resends an event that was not acknowledged, with a `retry_attempt`, and after a reconnect
the same message can arrive again with another `event_id`. An `event_id` identifies a delivery;
the message itself is identified by its channel and `ts`, Slack's own key for it.

## Decision

- The row's ID is `slack:<team>:<channel>:<ts>`, inserted with `on conflict do nothing`. A row
  that already exists means the delivery is a repeat: nothing is queued.
- The envelope is acknowledged after the insert and the queued job commit. If storing fails, no
  acknowledgement goes out, and Slack sends the event again.
- The socket stores only what a person wrote: messages without a subtype, `file_share` and
  `thread_broadcast`, with text, from a user who is not a bot and not mailroom. Edits, joins,
  topics and deletions are acknowledged and dropped.
- `slack_fetch`, a job, does what needs Slack's API: the sender's and channel's names, the
  mentions as names, the permalink. A bot posting as a user, which only `users.info` reveals, and
  a channel left out of `SLACK_CHANNELS` stop there, with the reason on the page.

## Alternatives considered

- **Key by `event_id`.** A second delivery of the same message would be a second proposal.
- **Acknowledge on receipt, store after.** A crash in between loses the message for good.
- **Call the API in the socket handler.** Slack waits for the acknowledgement; slow lookups there
  would bring resends. A job retries on its own schedule.

## Consequences

- The tests send the same message three times, once as Slack's retry, and get one proposal.
- An edited message is not read again; the proposal shows the text as first posted.
