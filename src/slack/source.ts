import { event, type Sql } from "../db.js";
import type { Handler, Job, Queue } from "../queue.js";
import { dateOfTs, plainText, type SlackApi, type SlackIdentity } from "./api.js";
import type { EventsApiPayload } from "./socket.js";

/**
 * Slack as a source. A message in a channel the bot was invited to becomes a
 * row, as an email does, and from triage on the pipeline is the same.
 *
 *   receive      from the socket: store the message once, by channel and ts
 *   slack_fetch  names for the sender, the channel and the mentions, and the
 *                permalink; then triage
 *
 * A message is identified by its channel and ts, which a resent event keeps,
 * so Slack's retries and a second delivery read nothing twice.
 */

/** Message subtypes a person writes; the rest are edits, joins, topics, deletions. */
const WRITTEN = new Set([undefined, "file_share", "thread_broadcast"]);

export interface SlackSource {
  identity: SlackIdentity;
  /** Channel names or IDs to read; empty reads every channel the bot is in. */
  channels: string[];
  maxChars: number;
}

export type Received = { outcome: "stored" | "known"; id: string } | { outcome: "ignored"; why: string };

/** Why an event is not a message to read, or nothing when it is one. */
function notToRead(e: Record<string, unknown>, identity: SlackIdentity): string | undefined {
  const subtype = typeof e.subtype === "string" ? e.subtype : undefined;
  if (e.type !== "message") return `a ${String(e.type)} event`;
  if (!WRITTEN.has(subtype)) return `a ${subtype} message`;
  if (typeof e.channel !== "string" || typeof e.ts !== "string") return "no channel or ts";
  // Bots, mailroom's own messages included, ask nothing of the team.
  if (e.bot_id || typeof e.user !== "string") return "written by a bot";
  if (e.user === identity.userId) return "written by mailroom";
  if (typeof e.text !== "string" || !e.text.trim()) return "no text";
  return undefined;
}

export async function receive(sql: Pick<Sql, "query">, queue: Queue, source: SlackSource, payload: EventsApiPayload): Promise<Received> {
  const e = payload.event ?? {};
  const why = notToRead(e, source.identity);
  if (why) return { outcome: "ignored", why };
  const channel = String(e.channel);
  const ts = String(e.ts);
  const user = String(e.user);
  const text = String(e.text);
  const team = payload.team_id ?? source.identity.teamId;
  const id = `slack:${team}:${channel}:${ts}`;
  const inserted = await sql.query(
    `insert into mailroom_messages (id, source, mailbox, external_id, thread_id, sender, body, status)
     values ($1, 'slack', $2, $3, $4, $5, $6, 'received') on conflict (id) do nothing returning id`,
    [id, `slack:${team}`, ts, typeof e.thread_ts === "string" ? e.thread_ts : null, user, text.slice(0, source.maxChars * 2)],
  );
  if (inserted.rows.length === 0) return { outcome: "known", id };
  await event(sql, id, "received", { source: "slack", channel, eventId: payload.event_id ?? null });
  await queue.enqueue("slack_fetch", { messageId: id }, { key: `slack_fetch:${id}` });
  return { outcome: "stored", id };
}

/** Whether a channel is one to read, by ID or by name, with or without "#". */
export function readsChannel(channels: string[], id: string, name: string): boolean {
  if (channels.length === 0) return true;
  return channels.some((entry) => {
    const wanted = entry.trim().replace(/^#/, "");
    return wanted === id || wanted.toLowerCase() === name.toLowerCase();
  });
}

export function slackHandlers(deps: { sql: Sql; queue: Queue; slack: SlackApi; source: SlackSource }): Record<string, Handler> {
  const { sql, queue, slack, source } = deps;
  return {
    async slack_fetch(job: Job) {
      const messageId = String(job.payload.messageId);
      const { rows } = await sql.query<{ id: string; external_id: string; sender: string; body: string; status: string }>(
        "select id, external_id, sender, body, status from mailroom_messages where id = $1",
        [messageId],
      );
      const row = rows[0];
      if (!row || row.status !== "received") return;
      const channelId = messageId.split(":")[2] ?? "";
      const channel = await slack.channel(channelId);
      if (!readsChannel(source.channels, channelId, channel.name)) {
        await sql.query("update mailroom_messages set status = 'skipped', subject = $2, updated_at = now() where id = $1", [
          row.id,
          `#${channel.name}`,
        ]);
        await event(sql, row.id, "skipped", { rule: `#${channel.name} is not in SLACK_CHANNELS` });
        return;
      }
      const author = await slack.user(row.sender);
      if (author.isBot) {
        await sql.query("update mailroom_messages set status = 'skipped', sender = $2, subject = $3, updated_at = now() where id = $1", [
          row.id,
          author.name,
          `#${channel.name}`,
        ]);
        await event(sql, row.id, "skipped", { rule: "written by a bot" });
        return;
      }
      const text = await plainText(row.body, async (id) => (await slack.user(id)).name);
      const link = await slack.permalink(channelId, row.external_id);
      await sql.query(
        `update mailroom_messages set status = 'fetched', sender = $2, subject = $3, received_at = $4, link = $5, body = $6, updated_at = now()
         where id = $1`,
        [row.id, author.name, `#${channel.name}`, dateOfTs(row.external_id), link, text.slice(0, source.maxChars)],
      );
      await event(sql, row.id, "fetched");
      await queue.enqueue("triage", { messageId: row.id }, { key: `triage:${row.id}` });
    },
  };
}
