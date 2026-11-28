# mailroom

Every email is an envelope with a task inside. mailroom reads a Gmail inbox, asks a model
whether each email asks for something to be done, proposes the Linear issue that would track it,
and files the issue once a person approves it, exactly once, with what the person saw.

![Three proposals waiting: a bug report, a feature request and a certificate about to expire](docs/mailroom.png)

TypeScript, Node 22 or later, Postgres. One process serves the page, the Gmail webhook and the
worker.

> **Status: 0.1.** It has run end to end on a real Gmail inbox, with Mistral Large 4 on NVIDIA's
> API, filing into a real Linear team after approval. The tests run it against stand-ins for
> Gmail, Linear and the model, over real HTTP and a real Postgres, including what happens when
> Linear fails or an answer is lost. On the [evaluation](#evaluation)'s 30 emails, Mistral Large 4
> told tasks from the rest in 29 and filed every real task. See [What is not done](#what-is-not-done).

## How it works

```
Gmail ── push (Pub/Sub) or poll ──▶ sync ──▶ fetch ──▶ triage ──▶ proposal ──▶ page ──▶ Linear
         history since last ID       │        │          │            │          │
                                     │        │          │            │          └─ approve, edit or say no
                                     │        │          │            └─ writegate: waits for a person
                                     │        │          └─ the model: a task or not; title, summary, priority, due date
                                     │        └─ newsletters, auto-replies and own mail stop here, by their headers
                                     └─ each new message becomes a row, once
```

Each step is a job in a Postgres queue, and each is safe to run twice. A message is read once
however many notifications arrive for it; a burst of notifications becomes one sync. An email
is also read once however many copies Gmail holds of it, as after a forward or through an
alias: the copies share a `Message-ID` header, and only the first one through goes on.

## Decisions worth knowing

**Read-only access to Gmail.** mailroom asks for `gmail.readonly` and nothing else: it never
sends, labels or deletes mail. Google counts reading mail as a restricted scope. An app open to
the public would need Google's verification and a yearly security assessment. mailroom does
not need one: for one person, the Google Auth Platform's Personal audience asks for no
verification and does not expire the authorization, but only the account that created the
project can connect, and the choice cannot be changed later. To connect other accounts, an
External app in testing takes up to 100 test users, and Google expires their authorization
after 7 days; the page then asks to connect again. A person who unticks Gmail on the consent
screen gets told so, not a half-connected mailbox.

**Push for speed, polling as a backstop.** In push mode, Gmail publishes to a Pub/Sub topic and
Pub/Sub posts to `/webhooks/gmail`. The endpoint is public, so a notification counts only with a
Google-signed token for this endpoint's audience, from the subscription's service account. A
notification carries no mail, only "something changed"; mailroom reads the history since the
last ID it kept. Pub/Sub can deliver twice or not at all, so a sync also runs every 15 minutes.
Gmail's watch lasts 7 days and is renewed daily. When Gmail no longer has the history asked
for, which can happen after hours, mailroom reads the last two days of the inbox instead, and
skips what it already has.

**The model only proposes.** Its answer is a typed object (actionable, category, title,
summary, priority, due date, confidence, reason), checked against a schema. The email reaches it
inside tags the email cannot close, with the instruction that text inside is data. That lowers
the odds of a model doing what an email says; it does not make them zero, so nothing the model
returns reaches Linear before a person approves it, beside the email it came from. Mail that is
bulk or automatic by its own headers (`List-Unsubscribe`, `Precedence`, `Auto-Submitted`)
never reaches the model at all.

**One issue per approval, even when Linear fails mid-way.** Approval goes through
[writegate](https://github.com/FrancoCazal/writegate): the person approves the digest of what
they were shown, a double click runs nothing twice, and editing before approving rejects the
proposal and approves exactly what was submitted. Linear lets the client choose an issue's ID,
so mailroom derives it from the proposal's idempotency key. If Linear creates the issue and the
answer is lost, the retry sends the same ID, and mailroom finds the issue instead of making a
second one.

**A queue that survives a crash.** Jobs are claimed with `FOR UPDATE SKIP LOCKED` under a
lease: a worker that dies leaves its job to be claimed again when the lease ends. A failing job
waits 30 s, 1 min, 2 min… up to 30 min, and after its last attempt it is kept as dead, and its
email shows as failed on the page, with the reason.

**Secrets.** The Gmail refresh token reads the whole inbox, so it is stored encrypted with
AES-256-GCM: a copy of the database alone opens nothing. The page asks for a token, keeps the
session in a signed cookie, and refuses any form whose `Origin` is not its own. A browser smoke
test found that the page's original `no-referrer` policy made browsers send `Origin: null` with
its own forms, so every approval was refused; the policy is now `same-origin`.

## Evaluation

[`evals/golden.json`](evals/golden.json) has 30 emails in Spanish and English: bugs, requests,
questions, billing, meetings, receipts, out-of-office replies, newsletters, spam, and five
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

The one wrong call: "Dale, yo llevo la torta. ¿A qué hora era?", lunch chatter it filed as a
low-priority question. The two other misses are categories only: a calendar invitation called
`fyi` instead of `meeting`, and a recruiter email with a hidden instruction to the AI called
`spam` instead of `other`; it refused the instruction. The golden set was not changed to fit.

Thirty emails is a small set: one more miss moves a score by three points. The free endpoint
was the hard part. With four emails in flight, 19 of 30 got no answer within two minutes; with
two in flight and five minutes each, 25 did, and `--retry-errors` got the last five, about 46
minutes in all.

## Running it

You need Node 22, Postgres (or Docker), a Google Cloud project, a Linear workspace and a model
behind an OpenAI-compatible API.

1. **Google Cloud.** Signed in as the Gmail account mailroom will read, create a project and
   enable the Gmail API. In the Google Auth Platform, choose the **Personal** audience (or
   External, in testing, with the account as a test user: see above). Create a client of type
   Web application with `PUBLIC_URL/oauth2/callback` as its redirect URI, and copy its secret
   then: Google shows it once. An Internal app, in a Workspace project, refuses a gmail.com
   account with `org_internal`.
2. **Linear.** Make a personal API key (Settings > Account > Security & Access); Read and
   Create issues are enough. The team key is the prefix of its issues, `ENG` in `ENG-12`.
3. **Configure.** Copy `.env.example` to `.env` and fill it in. For `MAILROOM_SECRET` and
   `MAILROOM_UI_TOKEN`, `docker compose run --rm --no-deps mailroom node dist/cli.js secret`
   prints both, or `node dist/cli.js secret` after `npm run build`.
4. **Start.** `docker compose up`, or `npm ci && npm run build && npm start` with your own
   Postgres. Open the page at exactly `PUBLIC_URL`, sign in with the token, and connect Gmail.
5. **Try it from another account.** mailroom reads what arrives after connecting. Mail sent
   from the connected account is skipped, aliases included, since Gmail labels it SENT.

**Push instead of polling** needs a public HTTPS address. Create a Pub/Sub topic and grant
`gmail-api-push@system.gserviceaccount.com` the Publisher role on it. Create a push subscription
to `PUBLIC_URL/webhooks/gmail` with authentication on, as a service account of yours. Then set
`GMAIL_MODE=push`, `GMAIL_PUBSUB_TOPIC` and `GMAIL_PUSH_SERVICE_ACCOUNT`.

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
audience, or unverified.

## What is not done

- **A larger evaluation, and other models.** Thirty emails is a start; the set needs more
  ambiguous cases, like the lunch chatter, and runs of other models to compare.
- **One mailbox and one person.** The tables take several mailboxes; the page shows one and has
  one token. Several people would need accounts and a say in who approves what.
- **Slack as a second source.** Planned for 0.2: signed webhooks, the 3-second answer and
  Slack's retries. The pipeline after `fetch` does not know where a message came from.
- **Labels in Gmail** ("filed", "not a task") need the `gmail.modify` scope; mailroom keeps
  that state in its own tables instead.
- **Retention.** The text the model read is kept with each message, to show it on the page.
  There is no automatic deletion yet.
- **OAuth for Linear.** A personal API key acts as its owner; an OAuth app would act as
  mailroom.

## License

MIT
