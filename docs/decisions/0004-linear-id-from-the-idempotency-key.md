# 0004. The Linear issue ID comes from the idempotency key

> **TL;DR:** Linear lets the client choose an issue's ID, so mailroom derives it from the
> proposal's idempotency key. A retry after a lost answer sends the same ID and finds the issue
> instead of creating a second one.

Accepted · November 2026

## Context

writegate runs an approved write once, but "once" ends at the network. If Linear creates the
issue and its answer is lost, the write looks failed, and a retry would create the issue again.
Linear's `IssueCreateInput` accepts an `id`, a UUID chosen by the client.

## Decision

- `uuidFromKey(key)` hashes `mailroom:<idempotency key>` with SHA-256 and shapes it as a
  version 4 UUID. The same proposal always gives the same ID.
- `createIssue` sends that ID. When the call fails, mailroom asks Linear for `issue(id)`: if it
  exists, the earlier attempt worked, and that issue is the result.

## Alternatives considered

- **Searching for an issue with the same title.** Titles repeat, and a person may have renamed
  the issue.
- **Recording "sent" before calling Linear.** Tells that a call started, not whether it landed.
- **A random ID per attempt.** Each retry would be a new issue.

## Consequences

- A lost answer, a timeout or a crash between the call and the record files one issue.
- The test suite covers it: the stand-in for Linear creates the issue and drops the answer,
  and the retry finds it.
- It relies on a Linear feature; another tracker without client-chosen IDs would need its own
  way to look up an earlier attempt.
