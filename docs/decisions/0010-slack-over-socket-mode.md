# 0010. Slack over Socket Mode

> **TL;DR:** mailroom reads Slack through Socket Mode: it opens a WebSocket to Slack, and events
> arrive on it. No public address, no request signatures to check, nothing listening for Slack
> on the network.

Accepted · November 2026

## Context

The roadmap planned Slack's Events API: Slack sends each event to a public HTTPS URL, signed with
the app's signing secret. mailroom usually runs on one person's machine, in Docker, with no
public address; Gmail's push mode is still untested for the same reason. Socket Mode delivers
the same event payloads over a connection the app opens.

## Decision

- Two tokens: the bot token (`xoxb-`) for `auth.test`, `users.info`, `conversations.info` and
  `chat.getPermalink`; an app-level token (`xapp-`) with `connections:write`, which only opens
  connections.
- `apps.connections.open` gives a one-time `wss://` URL. After `hello`, each `events_api`
  envelope is acknowledged with its `envelope_id`, once the message is stored
  ([0011](0011-a-slack-message-is-its-channel-and-ts.md)).
- Slack refreshes connections every few hours and says so with a `disconnect` message; any
  closed connection is reopened, after a backoff from 1 to 30 seconds.
- Both tokens are checked at start: a wrong bot token or app token stops `mailroom serve` with
  the reason. A token revoked later stops the reading and the page says so.
- The channels read are the ones the bot is invited to, and, if `SLACK_CHANNELS` lists any, only
  those.
- Slack is a source only. Approving stays on the page.

## Alternatives considered

- **The Events API.** Needs a public HTTPS endpoint, request signature checks and answers within
  three seconds; worth adding when mailroom runs on a server, with the same handler behind it.
- **Polling `conversations.history`.** No public address either, but one request per channel per
  interval, and since May 2025 Slack allows it one request a minute for apps distributed outside
  its Marketplace (an app built for its own workspace keeps 50 or more).

## Consequences

- An app in Socket Mode cannot be listed in the Slack Marketplace; mailroom is installed in one
  workspace by its owner.
- While mailroom is stopped nothing reads Slack; Slack resends unacknowledged events for a while,
  not forever, so messages posted during a long stop are not read.
- The connection is in the same process as the page and the worker, like Gmail's polling.
