# Decisions

One note per design decision: the context, what was decided, the alternatives and what it
costs. Each starts with a one-line summary.

| Note | Decision |
|---|---|
| [0001](0001-read-only-gmail.md) | Read Gmail with the read-only scope |
| [0002](0002-push-with-a-polling-backstop.md) | Push for speed, polling as a backstop |
| [0003](0003-the-model-only-proposes.md) | The model only proposes; a person approves what they saw |
| [0004](0004-linear-id-from-the-idempotency-key.md) | The Linear issue ID comes from the idempotency key |
| [0005](0005-a-queue-in-postgres.md) | A job queue in Postgres, no Redis |
| [0006](0006-one-copy-per-message-id.md) | One copy per Message-ID, and rules before the model |
| [0007](0007-the-schema-in-the-prompt.md) | The answer's schema goes in the prompt |
| [0008](0008-personal-audience.md) | A Personal app in the Google Auth Platform |
| [0009](0009-the-page-and-its-session.md) | The page: a token, a signed cookie and an Origin check |
| [0010](0010-slack-over-socket-mode.md) | Slack over Socket Mode, not the Events API |
| [0011](0011-a-slack-message-is-its-channel-and-ts.md) | A Slack message is its channel and ts |
