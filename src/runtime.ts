import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import pg from "pg";
import { fromPgPool } from "writegate/postgres";
import { PostgresStore } from "writegate/postgres";
import type { Config } from "./config.js";
import { event, migrate, type Sql } from "./db.js";
import { type Gmail, gmailClient } from "./gmail/api.js";
import { accessTokens, GOOGLE, type GoogleEndpoints, ReauthRequired } from "./gmail/oauth.js";
import { linearClient } from "./linear/api.js";
import { createIssueGuard, type Deps, handlers, onDeadJob } from "./pipeline.js";
import { type Handler, type Job, Queue } from "./queue.js";
import { decrypt } from "./secret.js";

/** Builds mailroom from its configuration: the database, the clients, the guard. */
export interface BuildOptions {
  /** These replace the real services in tests. */
  sql?: Sql;
  endpoints?: GoogleEndpoints;
  linearUrl?: string;
  model?: LanguageModel;
}

export async function build(config: Config, options: BuildOptions = {}) {
  const sql = options.sql ?? fromPgPool(new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 }));
  await migrate(sql);
  await new PostgresStore(sql).migrate();
  const endpoints = options.endpoints ?? GOOGLE;

  const linear = linearClient(config.LINEAR_API_KEY, options.linearUrl);
  const team = await linear.team(config.LINEAR_TEAM_KEY);
  if (!team) throw new Error(`Linear has no team with the key ${config.LINEAR_TEAM_KEY}, or the API key cannot see it.`);

  const provider = createOpenAICompatible({
    name: "model",
    baseURL: config.MODEL_BASE_URL,
    apiKey: config.MODEL_API_KEY,
    supportsStructuredOutputs: config.MODEL_JSON_SCHEMA,
  });

  const oauth = {
    clientId: config.GOOGLE_CLIENT_ID,
    clientSecret: config.GOOGLE_CLIENT_SECRET,
    redirectUri: new URL("/oauth2/callback", config.PUBLIC_URL).toString(),
  };
  // One token source per mailbox and refresh token, so access tokens are reused until they expire.
  const tokenSources = new Map<string, () => Promise<string>>();

  async function gmailFor(mailbox: string): Promise<Gmail> {
    const { rows } = await sql.query<{ refresh_token: string }>("select refresh_token from mailroom_mailboxes where email = $1", [
      mailbox,
    ]);
    const sealed = rows[0]?.refresh_token;
    if (!sealed) throw new Error(`${mailbox} is not connected.`);
    const key = `${mailbox}\u0000${sealed}`;
    let source = tokenSources.get(key);
    if (!source) {
      source = accessTokens(oauth, decrypt(sealed, config.MAILROOM_SECRET), endpoints);
      tokenSources.set(key, source);
    }
    const tokens = source;
    return gmailClient(async () => {
      try {
        return await tokens();
      } catch (error) {
        if (error instanceof ReauthRequired) {
          // Nothing will work until the person connects again: say so once,
          // on the page, and stop trying.
          await sql.query("update mailroom_mailboxes set needs_reauth = true where email = $1", [mailbox]);
          await event(sql, null, "needs_reauth", { mailbox });
          tokenSources.delete(key);
        }
        throw error;
      }
    }, endpoints.gmail);
  }

  const queue = new Queue(sql);
  const deps: Deps = {
    sql,
    queue,
    guard: createIssueGuard({ sql, linear, team, approvalDays: config.APPROVAL_DAYS }),
    linear,
    team,
    model: options.model ?? provider.chatModel(config.MODEL_NAME),
    structuredOutputs: config.MODEL_JSON_SCHEMA,
    owner: config.MAILROOM_OWNER,
    maxEmailChars: config.MODEL_MAX_EMAIL_CHARS,
    gmailFor,
  };

  const jobs: Record<string, Handler> = {
    ...handlers(deps),
    /** Push mode: Gmail's watch lasts 7 days; renewed daily, as Google advises. */
    async watch(job: Job) {
      const mailbox = String(job.payload.mailbox);
      if (!config.GMAIL_PUBSUB_TOPIC) return;
      const gmail = await gmailFor(mailbox);
      const { expiration } = await gmail.watch(config.GMAIL_PUBSUB_TOPIC);
      await sql.query("update mailroom_mailboxes set watch_expires_at = $2 where email = $1", [mailbox, new Date(Number(expiration))]);
      await queue.enqueue("watch", { mailbox }, { key: `watch:${mailbox}`, runAt: new Date(Date.now() + 86_400_000) });
    },
  };

  return {
    sql,
    deps,
    queue,
    endpoints,
    jobs,
    onError: (job: Job, error: unknown, outcome: "retry" | "dead") => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`[mailroom] ${job.kind} #${job.id} ${outcome === "dead" ? "failed for good" : "will retry"}: ${message}\n`);
      if (outcome === "dead") void onDeadJob(sql, job, error);
    },
  };
}
