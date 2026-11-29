# Roadmap

0.1 works end to end: a real Gmail inbox, Mistral Large 4 on NVIDIA's API, a real Linear team,
and 29 of 30 right on the [evaluation](../evals/RESULTS.md). What comes next, in order.

## To check

- **Push mode against real Gmail.** It has run only against stand-ins, because it needs a public
  HTTPS address. A Cloudflare Tunnel to a local instance is enough to test the watch, Pub/Sub's
  token and a real notification.
- **A Personal app past 7 days.** Google says Personal apps are not subject to the 7-day expiry
  of apps in testing; the first connection is from November 28, 2026.

## 0.2: Slack as a second source

Messages in chosen Slack channels become proposals, as emails do. Slack is a source here, not an
approval channel: decisions stay on the page.

- **A source interface first.** Today `sync` and `fetch` speak Gmail. They split into a source
  that delivers messages (ID, sender, subject or channel, text, link back) and the pipeline after
  it, which stays as it is. `mailroom_messages.source` already exists for this.
- **Slack's Events API.** A request counts only with a valid `X-Slack-Signature`, an HMAC of the
  timestamp and body under the app's signing secret, and a timestamp under five minutes old.
- **Answer within 3 seconds.** Slack retries a slow answer, so the endpoint only queues a job and
  answers at once; the work happens in the worker.
- **Slack's retries.** A retried event carries `X-Slack-Retry-Num` and the same `event_id`; the
  event ID becomes the message's key, so a retry reads nothing twice.
- **Scopes:** `channels:history` for public channels, `groups:history` for private ones, and the
  channels listed in the configuration.
- The issue's description links to the Slack message, as it links to the email today.

## Later

- **A larger evaluation.** More ambiguous cases, like the lunch chatter every model filed, held
  out from any prompt change, and several runs per model, so differences of one email mean
  something.
- **switchboard as the model.** The evaluation has run through
  [switchboard](https://github.com/FrancoCazal/switchboard), each model alone and through its
  `private` profile ([results](../README.md#by-model-through-switchboard)). Next, the running
  app: `MODEL_BASE_URL` pointed at it and a day of real mail.
- **Several people and mailboxes.** The tables take several mailboxes; the page has one owner and
  one token. Several people need accounts and a say in who approves what.
- **Retention.** The text the model read stays with each message, to show it on the page. It
  should go after a set number of days.
- **OAuth for Linear.** A personal API key acts as its owner; an OAuth app would act as mailroom.
- **Labels in Gmail,** only if someone asks: it needs `gmail.modify`
  ([why not now](decisions/0001-read-only-gmail.md)).

## Not planned

- **Filing without a person above a confidence threshold.** The confidence comes from the model
  an email could talk into a high number ([0003](decisions/0003-the-model-only-proposes.md)).
