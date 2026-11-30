# Roadmap

0.2 works end to end: a real Gmail inbox, Mistral Large 4 on NVIDIA's API, a real Linear team,
and 29 of 30 right on the [evaluation](../evals/RESULTS.md); Slack has had its first real run,
in a test workspace. What comes next, in order.

## To check

- **Push mode against real Gmail.** It has run only against stand-ins, because it needs a public
  HTTPS address. A Cloudflare Tunnel to a local instance is enough to test the watch, Pub/Sub's
  token and a real notification.
- **A Personal app past 7 days.** Google says Personal apps are not subject to the 7-day expiry
  of apps in testing; the first connection is from November 28, 2026.

## 0.2: Slack as a second source

Built: messages in the channels the bot is invited to become proposals, as emails do, over
Socket Mode instead of the Events API planned here, so no public address is needed
([0010](decisions/0010-slack-over-socket-mode.md)). Slack is a source, not an approval channel:
decisions stay on the page. Each message is read once however many times Slack sends it
([0011](decisions/0011-a-slack-message-is-its-channel-and-ts.md)). The tests run it against a
stand-in for Slack's Web API and Socket Mode, over a real WebSocket.

First real run, November 29, 2026: in a test workspace, "checkout has been throwing a 500 on
large orders since yesterday, can you take a look?", posted in Spanish in #work, became a proposal from Mistral Large 4
(high priority, bug, confidence 95%), with the sender's name and a link back to the message.

To check: a real refresh of the connection after a few hours, and a model's judgement on Slack
chatter, which the evaluation does not cover yet: its 30 cases are emails.

Then:

- **Slack cases in the evaluation,** requests, questions and chatter from channels, scored like
  the emails.
- **The Events API as an option,** for mailroom on a server: the same handler behind a signed
  HTTP endpoint.
- **Threads as context.** A reply in a thread is read alone today; the message it answers would
  help the model.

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
