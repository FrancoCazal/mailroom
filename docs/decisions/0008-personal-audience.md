# 0008. A Personal app in the Google Auth Platform

> **TL;DR:** For one person reading their own inbox, the Google Auth Platform's Personal
> audience needs no verification and does not expire the authorization. External, in testing,
> is the way to connect other accounts.

Accepted · November 2026

## Context

Reading Gmail is a restricted scope ([0001](0001-read-only-gmail.md)). An app open to anyone
needs Google's verification and a security assessment. Short of that, Google offers three
audiences: Internal, for a Workspace organization's members; External in testing, for up to 100
listed test users, whose authorization expires after 7 days; and Personal, for the account that
created the project only. During the first real setup, a project created under a Workspace
organization with the Internal audience refused a gmail.com account with `org_internal`.

## Decision

The setup recommends creating the project signed in as the Gmail account mailroom will read, and
choosing **Personal**. For other accounts, External in testing with each account as a test user.

## Alternatives considered

- **External, in testing.** Works for several accounts, but every authorization expires after 7
  days, and the consent screen warns that the app is unverified.
- **Internal.** Only for accounts inside the project's Workspace organization.
- **Verification.** The right path for a product open to the public; out of scope for a
  self-hosted tool.

## Consequences

- The choice cannot be changed later: a Personal project stays Personal.
- Only the creating account can connect. A second person needs their own project, or an
  External app.
- The page still handles a revoked authorization: the mailbox is marked, syncing stops, and the
  page asks to connect again.
