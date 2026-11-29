# Architecture

mailroom is one Node process and one Postgres database. The process serves the page, takes
Gmail's push notifications, holds a Socket Mode connection to Slack when Slack is a source, and
runs a worker; every step of a message's path is a job in a queue kept in Postgres. Nothing the
model returns reaches Linear before a person approves it.

## Components

```mermaid
flowchart LR
  gmail["Gmail API"]
  pubsub["Google Pub/Sub"]
  slack["Slack"]
  person(("Person"))

  subgraph proc["mailroom process"]
    hook["/webhooks/gmail"]
    timer["Sync timer<br/>poll or backstop"]
    socket["Slack socket<br/>Socket Mode"]
    worker["Worker<br/>sync · fetch · slack_fetch · triage"]
    web["Page"]
    guard["writegate guard"]
  end

  db[("Postgres")]
  model["Model endpoint"]
  linear["Linear API"]

  gmail -- "notifications" --> pubsub
  pubsub -- "push, OIDC token" --> hook
  hook -- "queue a sync" --> db
  timer -- "queue a sync" --> db
  slack -- "events, over a WebSocket<br/>mailroom opened" --> socket
  socket -- "store the message" --> db
  db -- "due jobs" --> worker
  worker -. "names, permalink" .-> slack
  worker -. "read history and mail" .-> gmail
  worker -- "one email" --> model
  worker -- "propose" --> guard
  person -- "decide" --> web
  web --> guard
  guard -- "create the issue,<br/>once approved" --> linear
```

| Part | Where | What it does |
|---|---|---|
| Page | `src/web/app.tsx`, `src/web/views.tsx` | Sign-in with a token, connecting Gmail, the proposals waiting, the recent outcomes |
| Push webhook | `POST /webhooks/gmail` | Checks the Google-signed token and queues a sync; the only route open without a session |
| Sync timer | `src/cli.ts` | Queues a sync every `GMAIL_POLL_SECONDS` in poll mode, every 15 minutes under push |
| Worker | `src/queue.ts`, `src/pipeline.ts` | Claims due jobs and runs their handlers |
| Triage | `src/triage/triage.ts` | One model call per email: a task or not, and the issue it would be |
| Guard | [writegate](https://github.com/FrancoCazal/writegate) | Holds each proposal until a person decides, binds the approval to what they saw, runs the write once |
| Gmail client | `src/gmail/` | OAuth with PKCE, history sync, message parsing, push verification |
| Slack socket | `src/slack/socket.ts` | Opens and reopens the Socket Mode connection; acknowledges each event once it is stored |
| Slack source | `src/slack/source.ts`, `src/slack/api.ts` | Which messages to store, `slack_fetch`, and the Web API calls for names and permalinks |
| Linear client | `src/linear/api.ts` | Team lookup, issue lookup by ID, issue creation |

## An email's path

```mermaid
flowchart TD
  n1["Notification or timer"] --> s["sync<br/>history since the last ID"]
  s -->|"each new message, once"| f["fetch<br/>read it, apply the rules"]
  f -->|"a copy, own mail, sent,<br/>newsletter, auto-reply"| sk["skipped"]
  f --> t["triage<br/>the model decides"]
  t -->|"nothing to do"| ig["ignored"]
  t --> p["proposed<br/>writegate holds it"]
  p -->|"approve, or edit and approve"| fi["filed in Linear"]
  p -->|"not a task"| rj["rejected"]
  p -->|"no answer in APPROVAL_DAYS"| ex["expired"]
  p -->|"Linear fails"| fa["failed<br/>Try again on the page"]
  fa -->|"retry"| fi
```

1. **sync** reads Gmail's history since the last history ID it kept and inserts one row per new
   message. The insert skips IDs already known, so a burst of notifications or a repeated sync
   reads each message once. When Gmail no longer has the history asked for (HTTP 404), it reads
   `in:inbox newer_than:2d` instead. The new history ID is saved after the messages.
2. **fetch** reads the message and decides whether it goes on. It stops, as `skipped` with a
   reason: a second copy of an email already read (same `Message-ID` header), mail labelled
   `SENT`, `DRAFT`, `SPAM`, `TRASH` or `CHAT`, mail from the mailbox itself, and mail whose
   headers mark it as bulk or automatic (`List-Unsubscribe`, `Precedence`, `Auto-Submitted`).
   None of these reach the model.
3. **triage** sends the email to the model inside `<email>` tags it cannot close, with the
   schema of the answer in the instructions. A "not a task" answer leaves the email `ignored`.
4. **propose** turns the answer into a proposed issue: title, description in Markdown with a
   link back to the email, priority, and a due date unless it is already past. writegate keeps
   it until a person decides.

## A Slack message's path

```mermaid
sequenceDiagram
  participant S as Slack
  participant K as Socket
  participant D as Postgres
  participant W as Worker
  participant M as Model

  S->>K: events_api envelope with a channel message
  K->>K: a person's message, not a bot's, not mailroom's?
  K->>D: insert slack:team:channel:ts if new, and queue slack_fetch
  K-->>S: acknowledge the envelope
  W->>D: claim slack_fetch
  W->>S: users.info, conversations.info, chat.getPermalink
  W->>D: names, mentions as names and the link, then queue triage
  W->>M: the message, as a Slack message
  M-->>W: a task or not, and the issue
  W->>D: proposed, waiting on the page
```

From triage on, a Slack message goes the email's way: the same proposal, the same page, the same
single filing ([0010](decisions/0010-slack-over-socket-mode.md)). The differences:

- **Identity.** The row is `slack:<team>:<channel>:<ts>`, which every delivery of the message
  shares; Slack's retries and a second delivery find it and queue nothing
  ([0011](decisions/0011-a-slack-message-is-its-channel-and-ts.md)).
- **Acknowledgement after storing.** An event whose insert fails is not acknowledged, and Slack
  sends it again.
- **What is dropped at once:** bots, mailroom's own messages, edits, joins and empty text. A bot
  posting as a user, and a channel outside `SLACK_CHANNELS`, stop at `slack_fetch` as `skipped`,
  with the reason on the page.
- **The prompt.** The model gets the same rules with "message" for "email", a channel instead of
  a subject, and chatter named as not a task. The email prompt the evaluation measured is
  unchanged.
- **The issue** says "Channel" and "Posted" instead of "Subject" and "Received", and links to the
  message in Slack.

## Approving

```mermaid
sequenceDiagram
  actor P as Person
  participant W as Page
  participant G as writegate
  participant L as Linear

  W->>P: proposal and its digest
  P->>W: Create the issue (digest)
  W->>G: approve(proposal, digest)
  G->>G: digest matches what was proposed?
  G->>L: issueCreate(id = uuid(idempotency key))
  L-->>G: EST-11
  G-->>W: executed
  Note over P,G: A second click finds the proposal executed and runs nothing.
  Note over G,L: If the answer is lost, the retry sends the same ID<br/>and mailroom finds the issue instead of making another.
```

- **What runs is what the person saw.** The approval names the digest of the proposal shown on
  the page. Editing before approving rejects the first proposal and approves a new one with
  exactly the submitted fields.
- **Once.** writegate records the decision before running the write, and the Linear issue ID
  comes from the proposal's idempotency key, so neither a double click nor a lost answer files
  a second issue.
- **One proposal per email.** Proposals run under `message:<id>`, and writegate's `dedupe: "run"`
  returns the existing proposal when the same email is triaged twice, as after a lost lease.

## Data

mailroom keeps four tables of its own; writegate keeps its proposals and audit log in two more,
`writegate_proposals` and `writegate_events`, in the same database.

| Table | One row per | Holds |
|---|---|---|
| `mailroom_mailboxes` | Connected Gmail account | Address, refresh token encrypted with AES-256-GCM, last history ID, watch expiry, whether Google revoked access |
| `mailroom_messages` | An email that reached the inbox, or a Slack message in a channel read | Source (`gmail` or `slack`), Gmail ID and thread or Slack `ts` and thread, `Message-ID`, sender, subject or channel, date, link, the text the model read (cut to `MODEL_MAX_EMAIL_CHARS`), status, the model's answer, proposal ID, the Linear issue, the last error |
| `mailroom_jobs` | Unit of work | Kind, key, payload, state, when it is due, attempts, lease, last error |
| `mailroom_events` | Step in a message's history | What happened and when, for the page and for whoever asks why |

`mailroom_messages` has a unique index on `(mailbox, rfc_message_id)`: the first copy of an
email to claim its `Message-ID` is the one that goes on.

### A message's status

The same for emails and Slack messages; for Slack, `fetch` is `slack_fetch`.

```mermaid
stateDiagram-v2
  [*] --> received
  received --> skipped: a rule stops it
  received --> fetched
  fetched --> ignored: the model finds nothing to do
  fetched --> triaged
  triaged --> proposed
  proposed --> filed: approved
  proposed --> rejected: not a task
  proposed --> expired: no answer in time
  proposed --> failed: Linear failed
  failed --> filed: retried
  received --> failed: a job ran out of attempts
  fetched --> failed: a job ran out of attempts
```

### A job's state

| State | Meaning |
|---|---|
| `queued` | Waiting until `run_at`. A key makes it unique while queued: a second sync for the same mailbox is dropped |
| `running` | Claimed by a worker with `FOR UPDATE SKIP LOCKED`, under a 5-minute lease. A worker that dies leaves it to be claimed again when the lease ends |
| `done` | Finished, or merged into a queued twin with the same key |
| `dead` | Failed its 6th attempt. Its email shows as failed on the page, with the step and the error |

A failed job waits 30 seconds, then 1, 2, 4… minutes, up to 30, before its next attempt.

## Security

- **Read-only Gmail.** The only scope is `gmail.readonly`; the callback refuses a grant without it.
- **The refresh token** is encrypted with AES-256-GCM under `MAILROOM_SECRET`; a copy of the
  database alone opens nothing.
- **The page** asks for `MAILROOM_UI_TOKEN`, compared in constant time, and keeps the session
  in a signed, HTTP-only cookie (`SameSite=Lax`, 30 days). Every POST must carry the page's own
  `Origin`. The referrer policy is `same-origin`, because `no-referrer` makes browsers send
  `Origin: null` with the page's own forms.
- **The push webhook** accepts a notification only with a Google-signed token for its audience,
  from the subscription's service account, with a verified email. An unknown mailbox is
  acknowledged and ignored.
- **The model** reads the email as data. Nothing it returns runs without a person's approval;
  see [the decision on that](decisions/0003-the-model-only-proposes.md).
