# Setup

From nothing to the first issue in Linear, in poll mode on your own machine. Push mode, which
needs a public address, comes after. The last section collects what went wrong during the first
real setup and how to fix it.

You need Docker (or Node 22 and Postgres 16), a Google account, a Linear workspace and a key for
a model behind an OpenAI-compatible API.

## 1. Google Cloud

1. Sign in to the Google Cloud console **as the Gmail account mailroom will read**, and create a
   project. With a gmail.com account it has no organization.
2. Enable the **Gmail API** for the project (APIs & Services > Library).
3. In **Google Auth Platform**, choose *Get started*:
   - *App information*: a name, such as "mailroom", and your support email.
   - *Audience*: **Personal**. Only this account can connect, no verification is needed, and the
     authorization does not expire. The choice is permanent; to connect other accounts, choose
     *External* instead and add each one under *Audience > Test users*
     ([why](decisions/0008-personal-audience.md)).
   - *Contact information*: your email. Accept the policy and create.
4. In **Clients**, create a client of type **Web application**, with this redirect URI:
   `http://127.0.0.1:4340/oauth2/callback` (that is, `PUBLIC_URL/oauth2/callback`). Google allows
   plain HTTP only for local addresses like this one.
5. **Copy the client secret right away**, or download the JSON. Google shows it once; later the
   console shows its last four characters only.

Adding the scope under *Data Access* is optional: mailroom asks for `gmail.readonly` when it
connects.

## 2. Linear

1. In **Settings > Account > Security & Access**, create a *Personal API key*. **Read** and
   **Create issues** are enough, limited to the team issues should go to. It starts with
   `lin_api_`.
2. Note the team's key: its *Identifier* in **Settings > Teams**, the prefix of its issues
   (`EST` in `EST-11`).

## 3. A model

Any OpenAI-compatible endpoint works. With NVIDIA's API catalog:

1. Sign in at build.nvidia.com and generate a key at build.nvidia.com/settings/api-keys. It starts
   with `nvapi-` and is shown once.
2. Pick a model marked **Free Endpoint**; its exact name is in the code sample on its page. The
   first evaluation used `mistralai/mistral-large-4-1t-a52b`. Avoid models with *reasoning* in the
   name: they write their thinking before the answer.
3. Check the key before going further (PowerShell shown; `curl` works the same):

   ```powershell
   Invoke-RestMethod https://integrate.api.nvidia.com/v1/chat/completions -Method Post `
     -Headers @{Authorization="Bearer nvapi-..."} -ContentType "application/json" `
     -Body '{"model":"mistralai/mistral-large-4-1t-a52b","messages":[{"role":"user","content":"hi"}],"max_tokens":10}'
   ```

NVIDIA's free tier is for development and testing, not for serving other people.

## 4. Configure

Copy `.env.example` to `.env` and fill it in. For the two secrets, build the image and let
mailroom print them:

```bash
docker compose build mailroom
docker compose run --rm --no-deps mailroom node dist/cli.js secret
```

| Variable | Required | Default | What it is |
|---|---|---|---|
| `MAILROOM_SECRET` | yes | | 32 random bytes in base64; encrypts the Gmail token and signs cookies |
| `MAILROOM_UI_TOKEN` | yes | | The page's password, at least 24 characters |
| `MAILROOM_OWNER` | no | `owner` | The name recorded on every decision |
| `DATABASE_URL` | yes | | Postgres connection string; Docker Compose sets its own |
| `HOST`, `PORT` | no | `127.0.0.1`, `4340` | Where the process listens |
| `PUBLIC_URL` | no | `http://127.0.0.1:4340` | Where the page is opened, and the base of the OAuth redirect |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | yes | | From step 1 |
| `GMAIL_MODE` | no | `poll` | `poll` or `push` |
| `GMAIL_POLL_SECONDS` | no | `60` | Seconds between syncs in poll mode, at least 15 |
| `LINEAR_API_KEY`, `LINEAR_TEAM_KEY` | yes | | From step 2 |
| `MODEL_BASE_URL`, `MODEL_API_KEY`, `MODEL_NAME` | yes | | From step 3; NVIDIA's base URL is `https://integrate.api.nvidia.com/v1` |
| `MODEL_JSON_SCHEMA` | no | `false` | `true` only if the endpoint supports structured outputs ([why](decisions/0007-the-schema-in-the-prompt.md)) |
| `MODEL_MAX_EMAIL_CHARS` | no | `6000` | Characters of each email the model reads |
| `APPROVAL_DAYS` | no | `7` | Days a proposal waits before it expires |

Push mode adds three more; see below.

## 5. Start and connect

```bash
docker compose up --build
```

A healthy start logs three lines: the page's address, the Linear team it found with the model,
and `reading Gmail every 60 s`. Open the page at **exactly**
`PUBLIC_URL` (`127.0.0.1`, not `localhost`), sign in with the token, choose *Connect Gmail*, and
leave the Gmail box ticked on Google's screen. The page then says "Reading you@gmail.com from now
on."

Without Docker: `npm ci && npm run build && npm start`, with your own Postgres in `DATABASE_URL`.

## 6. Try it

Send an email **from another account**. mailroom skips mail sent from the connected account,
aliases included, and reads only what arrives after connecting. Within one poll interval,
reload the page: a request shows as a proposal; a thank-you shows under *Recently* as "not a
task". Approve the proposal and the issue appears in Linear.

## Slack

Optional: messages in Slack channels become proposals too, through Socket Mode, so mailroom needs
no public address for it ([why](decisions/0010-slack-over-socket-mode.md)). A free workspace made
for trying it keeps real conversations out of screenshots.

1. At [api.slack.com/apps](https://api.slack.com/apps): **Create New App → From a manifest**,
   pick the workspace, and paste:

   ```json
   {
     "display_information": { "name": "mailroom", "description": "Turns requests in Slack into Linear issues, after a person approves them." },
     "features": { "bot_user": { "display_name": "mailroom", "always_online": false } },
     "oauth_config": { "scopes": { "bot": ["channels:history", "groups:history", "channels:read", "groups:read", "users:read"] } },
     "settings": {
       "event_subscriptions": { "bot_events": ["message.channels", "message.groups"] },
       "socket_mode_enabled": true,
       "org_deploy_enabled": false,
       "token_rotation_enabled": false
     }
   }
   ```

   The history scopes read messages, the read scopes give channel and people's names. Nothing
   lets mailroom post.
2. **Basic Information → App-Level Tokens → Generate Token and Scopes**: any name, the scope
   `connections:write`. That is `SLACK_APP_TOKEN`, `xapp-...`.
3. **Install App → Install to Workspace**. The **Bot User OAuth Token** is `SLACK_BOT_TOKEN`,
   `xoxb-...`.
4. In `.env`:

   ```
   SLACK_BOT_TOKEN=xoxb-...
   SLACK_APP_TOKEN=xapp-...
   SLACK_CHANNELS=
   ```

   `SLACK_CHANNELS` narrows what is read, by name or ID, comma-separated; empty reads every
   channel the bot is in.
5. Recreate the container (`docker compose up -d --force-recreate`). The log says
   `reading Slack <workspace> over Socket Mode`, then `slack: connected`, and the page's header
   shows the workspace. Every event after that gets one log line saying whether it was stored or
   why not, without the message's text.
6. In a channel: `/invite @mailroom`, then post a request from your own account. It shows on the
   page as a proposal, with *Open in Slack*; a "thanks!" shows under *Recently* as "not a task".

## Push mode

Push needs mailroom reachable over public HTTPS: a server, or a tunnel to your machine such as
Cloudflare Tunnel. It has run only against stand-ins so far ([roadmap](roadmap.md)).

1. Set `PUBLIC_URL` to the public address, and add `PUBLIC_URL/oauth2/callback` to the client's
   redirect URIs.
2. Create a Pub/Sub topic, and grant `gmail-api-push@system.gserviceaccount.com` the **Pub/Sub
   Publisher** role on it.
3. Create a push subscription to `PUBLIC_URL/webhooks/gmail` with authentication on, as a service
   account of yours.
4. Set `GMAIL_MODE=push`, `GMAIL_PUBSUB_TOPIC=projects/<project>/topics/<topic>` and
   `GMAIL_PUSH_SERVICE_ACCOUNT=<that service account>`. `GMAIL_PUSH_AUDIENCE` defaults to the
   endpoint's URL; set it only if the subscription uses another audience.

mailroom renews Gmail's watch daily and still syncs every 15 minutes
([why](decisions/0002-push-with-a-polling-backstop.md)).

## Updating

```bash
git pull
docker compose build mailroom
docker compose up --force-recreate
```

Recreating the container without building keeps the old code.

## When something goes wrong

| What you see | Why | What to do |
|---|---|---|
| `MAILROOM_SECRET: 32 bytes in base64` or `MAILROOM_UI_TOKEN: at least 24 characters` at start | The line is empty, or the value was pasted with a space or quotes | Generate both again (step 4) and paste the two lines as printed |
| `Linear has no team with the key ENG, or the API key cannot see it` | `LINEAR_TEAM_KEY` is still the example, or the key is limited to another team | Use your team's *Identifier*; check the key's team access |
| Google says `Error 403: org_internal` | The app's audience is Internal, in a Workspace project, and the account is outside it | A Personal project created with the account itself, or External with the account as a test user |
| "Google sent no refresh token" after connecting | Google remembers an earlier grant | Remove mailroom at myaccount.google.com/permissions and connect again |
| The page says Google stopped accepting mailroom's access | Google revoked the authorization: 7 days passed in testing mode, or the password changed | *Connect again* on the page |
| "This form must be sent from mailroom's own page" | The page was opened at an address other than `PUBLIC_URL` | Open it at exactly `PUBLIC_URL` |
| Test emails show as *skipped*, "sent from this account" | They were sent from the connected account or one of its aliases | Send from another account |
| `triage will retry: The model's answer did not match the schema (...)` | The model answered with other fields | Try another model; set `MODEL_JSON_SCHEMA=true` only if the endpoint supports structured outputs |
| The log still shows old behaviour after `git pull` | The container was recreated without rebuilding | `docker compose build mailroom`, then recreate |
| NVIDIA answers 403 with a key that works elsewhere | An account access problem NVIDIA has reported since August 2026 | Write to help@build.nvidia.com, or use another provider |
| `Slack needs both SLACK_BOT_TOKEN (xoxb-) and SLACK_APP_TOKEN (xapp-), or neither.` | One of the two is empty | Both, from steps 2 and 3 of Slack's setup, or neither |
| `Slack refused SLACK_BOT_TOKEN (invalid_auth)` at start | The bot token is wrong, or the app was reinstalled and the token changed | Copy the Bot User OAuth Token again |
| `Slack refused SLACK_APP_TOKEN (...)` at start | The app-level token lacks `connections:write`, or Socket Mode is off | Generate the token with that scope; turn Socket Mode on under *Socket Mode* |
| The log has `slack: connected` but no `slack:` line when you post | Slack is sending nothing: the bot is not in the channel, or the app has no `message.channels` event | `/invite @mailroom` in the channel; under *Event Subscriptions*, events on and `message.channels` and `message.groups` listed, then reinstall the app |
| The log says `slack: ignored ...` for your message | A rule stopped it: the reason follows, such as `written by a bot` | Post from your own account, as a person, in a channel |
| Nothing from a Slack channel reaches the page, and the log says `stored` | The channel is not in `SLACK_CHANNELS`, or the model found no task | Check *Recently* for "is not in SLACK_CHANNELS" or "not a task" |
| The evaluation stalls or many emails time out | The free endpoint is slow or queueing | `EVAL_CONCURRENCY=2`, `EVAL_TIMEOUT_SECONDS=300`, then `npm run eval -- --write --retry-errors` |
