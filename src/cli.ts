#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { serve } from "@hono/node-server";
import { loadConfig } from "./config.js";
import { work } from "./queue.js";
import { build } from "./runtime.js";
import { newSecret } from "./secret.js";
import { createApp } from "./web/app.js";

// mailroom serve     the page, the webhook, the worker and Slack's socket, in one process
// mailroom secret    a MAILROOM_SECRET and a MAILROOM_UI_TOKEN for a new .env

const log = (message: string) => process.stderr.write(`[mailroom] ${message}\n`);

async function start() {
  const config = loadConfig();
  const runtime = await build(config);
  const { sql, queue, deps } = runtime;

  const app = createApp({ deps, config, endpoints: runtime.endpoints, slack: runtime.slack });
  const server = serve({ fetch: app.fetch, hostname: config.HOST, port: config.PORT });
  log(`page at ${config.PUBLIC_URL} (listening on ${config.HOST}:${config.PORT})`);
  log(`issues go to ${deps.team.key} (${deps.team.name}); the model is ${config.MODEL_NAME}`);

  const stop = new AbortController();
  const worker = work(queue, { handlers: runtime.jobs, onError: runtime.onError }, stop.signal);

  // Polling, or a slower backstop under push: Pub/Sub can delay or drop a
  // notification, and a sync with nothing new costs one request.
  const everyMs = config.GMAIL_MODE === "poll" ? config.GMAIL_POLL_SECONDS * 1000 : 15 * 60_000;
  const tick = async () => {
    const { rows } = await sql.query<{ email: string }>("select email from mailroom_mailboxes where not needs_reauth");
    for (const { email } of rows) await queue.enqueue("sync", { mailbox: email }, { key: `sync:${email}` });
  };
  await tick();
  const timer = setInterval(() => void tick().catch((error: unknown) => log(`sync: ${String(error)}`)), everyMs);
  if (config.GMAIL_MODE === "push") {
    const { rows } = await sql.query<{ email: string }>("select email from mailroom_mailboxes where not needs_reauth");
    for (const { email } of rows) await queue.enqueue("watch", { mailbox: email }, { key: `watch:${email}` });
  }
  log(config.GMAIL_MODE === "poll" ? `reading Gmail every ${config.GMAIL_POLL_SECONDS} s` : "waiting for Gmail's push notifications");

  const slack = await runtime.readSlack(stop.signal, log);
  if (slack && runtime.slack) {
    const channels = config.SLACK_CHANNELS.length ? config.SLACK_CHANNELS.join(", ") : "every channel the bot is in";
    log(`reading Slack ${runtime.slack.team} over Socket Mode: ${channels}`);
  }

  const shutdown = async () => {
    clearInterval(timer);
    stop.abort();
    await Promise.all([worker, slack?.done]);
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

function secret() {
  process.stdout.write(`MAILROOM_SECRET=${newSecret()}\nMAILROOM_UI_TOKEN=${randomBytes(24).toString("base64url")}\n`);
}

const command = process.argv[2] ?? "serve";
const run = command === "secret" ? async () => secret() : command === "serve" ? start : undefined;
if (!run) {
  log(`Unknown command "${command}". Use: mailroom serve | mailroom secret`);
  process.exit(1);
}
run().catch((error: unknown) => {
  log(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
