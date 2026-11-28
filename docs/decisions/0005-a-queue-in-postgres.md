# 0005. A job queue in Postgres

> **TL;DR:** Every step is a job in a Postgres table, claimed with `FOR UPDATE SKIP LOCKED`
> under a lease, retried with backoff and kept as dead after its last attempt. No Redis.

Accepted · November 2026

## Context

Each email passes through several steps that call outside services and can fail: reading
Gmail, calling the model, creating the issue. A crash or a restart must not lose an email, and
two workers must not process the same one. mailroom already needs Postgres for its state and
for writegate.

## Decision

- `mailroom_jobs` holds the queue. A worker claims the next due job with
  `FOR UPDATE SKIP LOCKED` and a 5-minute lease; a job whose lease ended can be claimed again.
- A failed job waits 30 seconds, then 1, 2, 4… minutes, up to 30. After its 6th attempt it is
  kept as `dead`, and its email shows as failed on the page with the step and the error.
- A job can carry a key, unique while queued: a second sync for the same mailbox is dropped,
  and a failed job whose twin is already queued is merged into it.
- Each handler is safe to run twice, since a lease can end while a slow job is still running.

## Alternatives considered

- **Redis with BullMQ.** A second service to run and back up, and the jobs would live apart
  from the rows they change.
- **pg-boss.** A full Postgres queue for Node. It does all of this and more; under 200 lines
  were enough here, and each step is visible.
- **No queue: do everything in the request.** A slow model or a Linear outage would fail the
  sync, and nothing would retry it.

## Consequences

- One database to run and to back up.
- Throughput is bounded by Postgres, far beyond one inbox's needs.
- Handlers have to be idempotent: inserts skip known rows, proposals dedupe per email, and the
  Linear ID makes creation safe to repeat ([0004](0004-linear-id-from-the-idempotency-key.md)).
