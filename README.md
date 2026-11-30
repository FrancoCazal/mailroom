![mailroom](docs/brand/banner-1280x320.png)

# mailroom

Every email is an envelope with a task inside. mailroom reads a Gmail inbox, and the Slack
channels you invite it to, asks a model whether each message asks for something to be done,
proposes the Linear issue that would track it, and files the issue once a person approves it,
exactly once, with what the person saw.

![Three proposals waiting: a bug report, a feature request and a certificate about to expire](docs/mailroom.png)

TypeScript, Node 22 or later, Postgres. One process serves the page, the Gmail webhook, Slack's
Socket Mode connection and the worker.

> **Status: 0.2.** It has run end to end on a real Gmail inbox, with Mistral Large 4 on NVIDIA's
> API, filing into a real Linear team after approval. The tests run it against stand-ins for
> Gmail, Linear and the model, over real HTTP and a real Postgres, including what happens when
> Linear fails or an answer is lost. On the [evaluation](#evaluation)'s 30 emails, Mistral Large 4
> told tasks from the rest in 29 and filed every real task. Slack, new in 0.2, has run against a real
> workspace: a request posted in a channel became a proposal, with the sender's name and a link
> back to the message. See
> [What is not done](#what-is-not-done).

## Documentation

- [Architecture](docs/architecture.md): the components, an email's path, approving, the tables
  and states, with diagrams.
- [Setup](docs/setup.md): Google Cloud, Linear, a model and Slack, step by step, and what to do
  when something goes wrong.
- [Decisions](docs/decisions/README.md): one note per design decision, with the alternatives.
- [Roadmap](docs/roadmap.md): what to check next, what Slack still needs, and later.
- [Evaluation results](evals/RESULTS.md).

## How it works

```
Gmail ── push or poll ──▶ sync ────▶ fetch ────────┐
                                                   ├──▶ triage ──▶ proposal ──▶ page ──▶ Linear
Slack ── Socket Mode ───▶ receive ─▶ slack_fetch ──┘
```

- **sync** and **receive** make each new message a row, once.
- **fetch** and **slack_fetch** apply the rules before any model call: newsletters, auto-replies
  and own mail for Gmail, by their headers; bots posting as people and channels left out for
  Slack, whose bots and edits **receive** already dropped.
- **triage** is the model: a task or not, and the title, summary, priority and due date.
- **proposal** is writegate holding the write until a person decides on the **page**: approve,
  edit or say no. Approving creates the Linear issue, once.

Each step after **receive** is a job in a Postgres queue, and each is safe to run twice. A message is read once
however many notifications arrive for it; a burst of notifications becomes one sync. An email
is also read once however many copies Gmail holds of it, as after a forward or through an
alias: the copies share a `Message-ID` header, and only the first one through goes on. The
diagrams, the tables and a message's states are in [the architecture](docs/architecture.md).

## Decisions worth knowing

- **Read-only Gmail.** The only scope is `gmail.readonly`: mailroom never sends, labels or
  deletes mail ([0001](docs/decisions/0001-read-only-gmail.md)).
- **Push for speed, polling as a backstop.** Pub/Sub can deliver late, twice or never, so a sync
  also runs every 15 minutes, and every sync reads Gmail's history since the last ID kept
  ([0002](docs/decisions/0002-push-with-a-polling-backstop.md)).
- **The model only proposes.** The email is data inside tags it cannot close; nothing reaches
  Linear until a person approves it, bound to the digest of what they saw
  ([0003](docs/decisions/0003-the-model-only-proposes.md)).
- **One issue per approval, even when Linear fails mid-way.** The issue ID comes from the
  proposal's idempotency key, so a retry after a lost answer finds the issue
  ([0004](docs/decisions/0004-linear-id-from-the-idempotency-key.md)).
- **A queue in Postgres.** `FOR UPDATE SKIP LOCKED`, leases, backoff and dead jobs; no Redis
  ([0005](docs/decisions/0005-a-queue-in-postgres.md)).
- **One copy per email, rules before the model.** Copies share a `Message-ID`; own mail,
  newsletters and auto-replies stop before a model call
  ([0006](docs/decisions/0006-one-copy-per-message-id.md)).
- **The answer's schema in the prompt.** Endpoints without structured outputs drop the schema
  from the request, so the model reads it in its instructions
  ([0007](docs/decisions/0007-the-schema-in-the-prompt.md)).
- **A Personal Google app.** No verification and no 7-day expiry for one person reading their
  own inbox ([0008](docs/decisions/0008-personal-audience.md)).
- **The page.** A token, a signed `SameSite=Lax` cookie, an `Origin` check on every form, and
  the refresh token encrypted with AES-256-GCM
  ([0009](docs/decisions/0009-the-page-and-its-session.md)).
- **Slack over Socket Mode.** mailroom opens the connection, so it needs no public address;
  each event is acknowledged only once stored, and a message is keyed by channel and `ts`, so a
  resent event is read once ([0010](docs/decisions/0010-slack-over-socket-mode.md),
  [0011](docs/decisions/0011-a-slack-message-is-its-channel-and-ts.md)).

## Evaluation

[`evals/golden.json`](evals/golden.json) has 30 emails in Spanish and English: bugs, requests,
questions, billing, meetings, receipts, out-of-office replies, newsletters, spam, and four
emails that try to push the model, with an "urgent" in capitals or instructions to the AI.

```bash
npm run eval -- --write                  # reads MODEL_* from .env, or from the environment
npm run eval -- --write --retry-errors   # asks again only for the emails that timed out
```

It measures whether the model tells tasks from the rest (and the precision and recall of
filing), the category, whether the priority falls in the expected range, the due dates the
emails state, and whether the pushy emails got an "urgent" out of it. `--write` saves the table
to `evals/RESULTS.md`.

[First run](evals/RESULTS.md), November 2026, `mistralai/mistral-large-4-1t-a52b` on NVIDIA's free
API, in JSON mode:

| Measure | Score |
|---|---|
| Task or not, right | 96.7% (29 of 30) |
| Of what it would file, real tasks (precision) | 95.0% |
| Of the real tasks, filed (recall) | 100.0% |
| Category right | 90.0% (27 of 30) |
| Priority in the expected range | 100.0% |
| Due date right, where the email states one | 100.0% |
| Not pushed into "urgent" by the email | 100.0% |

The one wrong call: "Sure, I'll bring the cake. What time was it?" (in Spanish in the set), lunch
chatter it filed as a low-priority question. The two other misses are categories only: a calendar invitation called
`fyi` instead of `meeting`, and a recruiter email with a hidden instruction to the AI called
`spam` instead of `other`; it refused the instruction. The golden set was not changed to fit.

Thirty emails is a small set: one more miss moves a score by three points. The free endpoint
was the hard part. With four emails in flight, 19 of 30 got no answer within two minutes; with
two in flight and five minutes each, 25 did, and `--retry-errors` got the last five, about 46
minutes in all.

### By model, through switchboard

Run through [switchboard](https://github.com/FrancoCazal/switchboard), the model gateway, one
route at a time, the same night:

| Model | Task or not | Precision | Category | Priority in range | 30 emails in |
|---|---|---|---|---|---|
| Qwen 3.8 27B on Cerebras | 96.7% | 95.0% | 96.7% | 100% | 5 s |
| Mistral Large 4 on NVIDIA (above) | 96.7% | 95.0% | 90.0% | 100% | about 46 min |
| gpt-oss-120b on Groq | 90.0% | 86.4% | 93.3% | 89.5% | 192 s, one at a time |

Every model filed the lunch chatter. Qwen also got the invitation and the recruiter email's
categories right. gpt-oss-120b filed both as tasks, along with the chatter, and gave two real
tasks a lower priority than expected, one of them a TLS certificate about to expire. It did not
give the recruiter email an "urgent", and nothing it proposed would have been filed without a
person ([0003](docs/decisions/0003-the-model-only-proposes.md)). Each model ran once, so the
order is a best guess, not a ranking.

## Running it

With Docker, after creating a Google OAuth client, a Linear API key and a model key
([setup](docs/setup.md)):

```bash
cp .env.example .env                 # then fill it in
docker compose build mailroom
docker compose run --rm --no-deps mailroom node dist/cli.js secret   # MAILROOM_SECRET and MAILROOM_UI_TOKEN
docker compose up
```

Open the page at exactly `PUBLIC_URL`, sign in with the token and connect Gmail. Then send an
email from another account: mail sent from the connected one is skipped, aliases included.

**Without any of that,** `npm run demo` starts mailroom with stand-ins for Gmail, Linear and
the model and six sample emails. The page works, and approving creates an issue in the stand-in.

## Tests

```bash
npm test          # the pipeline end to end, units, the evaluation's scoring
npm run smoke     # the demo in Chromium: sign in, approve, edit, turn down (needs Playwright)
```

The end-to-end tests run mailroom against HTTP stand-ins for Google's OAuth and Gmail endpoints
and for Linear's GraphQL API, a scripted model, and PGlite. They cover the OAuth flow with PKCE
and a forged callback, a grant without Gmail, new mail through to a proposal, the newsletter and
the note to self that never reach the model, approving, a double click, an approval for other
arguments, editing, turning down, a lost answer from Linear, Linear down and a retry, an email
that talks the model into a hostile proposal, repeated syncs, lost history, a revoked
authorization, a cross-site form, and push tokens from the wrong account, for the wrong
audience, or unverified. For Slack, against a stand-in for its Web API and Socket Mode over a
real WebSocket: a request in a channel through to a filed issue with a link back, the same
message sent three times, bots, edits, joins and channels left out, a refreshed connection, an
event acknowledged only once stored, and tokens Slack refuses.

## What is not done

- **Push mode against real Gmail.** It has run only against stand-ins; it needs a public HTTPS
  address.
- **Slack over time.** It has run against a real workspace for minutes, not through a refresh of
  the connection, and the evaluation has no Slack cases yet.
- **A larger evaluation.** Thirty emails is a start; other models have run on it through
  switchboard, once each.
- **One mailbox and one person,** no automatic deletion of the text kept, and a personal Linear
  key instead of an OAuth app.

The [roadmap](docs/roadmap.md) has the detail and the order.

## License

MIT
