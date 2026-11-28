# 0006. One copy per Message-ID, and rules before the model

> **TL;DR:** Gmail can hold two copies of one email, so the first copy to claim its
> `Message-ID` header goes on and the others are skipped. Rules on labels and headers stop own
> mail, newsletters and auto-replies before they cost a model call.

Accepted · November 2026

## Context

In the first real run, an email sent to the connected account from an alias of the same
account arrived twice in Gmail, with two Gmail IDs. mailroom read both, and the page showed
both as "not a task", which read as the model's verdict when no model had seen them.

## Decision

- Every copy of an email shares its `Message-ID` header. `mailroom_messages` has a unique index
  on `(mailbox, rfc_message_id)`; the fetch step claims it, and a copy that finds it taken is
  skipped as "another copy of an email already read". The claim comes before the other rules,
  so which copy goes on does not depend on their order.
- Rules on what Gmail and the headers already say: labels `SENT`, `DRAFT`, `SPAM`, `TRASH` and
  `CHAT`, mail from the mailbox itself, and bulk or automatic headers (`List-Unsubscribe`,
  `Precedence`, `Auto-Submitted`).
- Two outcomes on the page: **skipped**, when a rule stopped the email, with the rule as the
  reason; **not a task**, only when the model read it and found nothing to do.

## Alternatives considered

- **Deduplicating by sender, subject and date.** Two different emails can share all three.
- **Letting the model decide on everything.** It costs a call per newsletter, and a model can
  be talked into treating a newsletter as a request.

## Consequences

- Mail sent from the connected account never becomes an issue, aliases included. Testing
  needs a second account.
- An email without a `Message-ID` header is read once per copy; well-formed mail always has one.
