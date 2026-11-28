import type { Sql } from "writegate/postgres";

export type { Sql };

/**
 * mailroom's own tables. writegate keeps its proposals and audit log in its
 * two tables beside these.
 *
 * - mailboxes: a connected Gmail account, its refresh token encrypted, and
 *   where its history was last read.
 * - messages: one row per email that reached the inbox, and where it is in the
 *   pipeline. The body kept is what the model read, cut to its limit. Gmail
 *   can hold two copies of one email, after a forward or through an alias:
 *   the Message-ID header, unique per mailbox, lets only one of them through.
 * - jobs: the queue. A job with a key is unique while queued, so a burst of
 *   notifications becomes one sync.
 * - events: what happened to each message, in order, for the page and for
 *   whoever asks why.
 */
const MIGRATION = `
create table if not exists mailroom_mailboxes (
  email text primary key,
  refresh_token text not null,
  history_id text,
  watch_expires_at timestamptz,
  needs_reauth boolean not null default false,
  connected_at timestamptz not null default now()
);

create table if not exists mailroom_messages (
  id text primary key,
  source text not null,
  mailbox text not null,
  external_id text not null,
  thread_id text,
  sender text,
  subject text,
  received_at timestamptz,
  link text,
  body text,
  status text not null,
  triage jsonb,
  proposal_id text,
  issue jsonb,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mailroom_messages_status on mailroom_messages (status, updated_at desc);

create table if not exists mailroom_jobs (
  id bigserial primary key,
  kind text not null,
  key text,
  payload jsonb not null default '{}',
  state text not null default 'queued',
  run_at timestamptz not null default now(),
  attempts int not null default 0,
  max_attempts int not null default 6,
  locked_until timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create unique index if not exists mailroom_jobs_queued_key on mailroom_jobs (key) where state = 'queued';
create index if not exists mailroom_jobs_due on mailroom_jobs (state, run_at);

create table if not exists mailroom_events (
  id bigserial primary key,
  message_id text,
  at timestamptz not null default now(),
  kind text not null,
  detail jsonb
);
create index if not exists mailroom_events_message on mailroom_events (message_id, id);

alter table mailroom_messages add column if not exists rfc_message_id text;
create unique index if not exists mailroom_messages_rfc_id on mailroom_messages (mailbox, rfc_message_id);
`;

export async function migrate(sql: Sql): Promise<void> {
  await sql.transaction(async (tx) => {
    for (const statement of MIGRATION.split(";").map((part) => part.trim()).filter(Boolean)) {
      await tx.query(statement);
    }
  });
}

/** Records a step in a message's history. */
export async function event(sql: Pick<Sql, "query">, messageId: string | null, kind: string, detail?: unknown): Promise<void> {
  await sql.query("insert into mailroom_events (message_id, kind, detail) values ($1, $2, $3)", [
    messageId,
    kind,
    detail === undefined ? null : JSON.stringify(detail),
  ]);
}
